import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import { ChatViewProvider } from './chatView';
import { listModels, ApiStyle, setWireLogger } from './gemmaClient';
import { getLogger, initLogger } from './log';
import { humanize } from './humanErrors';
import { ArtifactPanelProvider } from './editor/artifactPanel';
import { HistoryTreeProvider } from './editor/historyView';
import {
  maybeShowOnboarding,
  resetOnboarding,
  runOnboarding,
  checkEndpoint,
  checkModel,
  pickPermissionMode,
  pickPersona
} from './editor/onboarding';
import { registerDiffPreview, showDiffAgainstFile } from './editor/diffPreview';
import { pickRiskLevel, createRiskLevelStatusBar } from './editor/riskLevel';
import { registerCoreTools } from './agent/tools';
import { registerReadDiagnosticsTool } from './editor/readDiagnosticsTool';
import {
  createWorkspaceFileWatcher,
  disposeWorkspaceFileWatcher
} from './editor/fileWatcher';
import { recordTelemetry, telemetryStatusMessage } from './editor/telemetry';
import { setTrajectoryStoragePath } from './agent/trajectory';
import { loadSkills, defaultRoots } from './skills/loader';
import { runInstallSkillCommand, runUninstallSkillCommand } from './editor/skillCommands';
import { configureRouter } from './skills/router';
import { configureBridge, disposeBridge, getBridge } from './skills/routerBridge';
import { configureRepoMap, disposeRepoMap, getRepoMap } from './skills/repoMap';
import { setLoadedSkills } from './skills/registry';

export function activate(context: vscode.ExtensionContext) {
  const logger = initLogger();
  const bootStamp = new Date().toISOString();
  logger.info(`Gemma Chat (experimental) activated — loaded ${bootStamp}`);
  logger.info(`VS Code ${vscode.version} · ${process.platform} · node ${process.version}`);

  // Vertical A: register the core tool set once on activation. Skill-provided
  // tools register themselves dynamically via registerTool() in Vertical C's
  // skill loader.
  try {
    registerCoreTools();
    logger.info('core tools registered');
  } catch (e) {
    logger.warn('registerCoreTools failed (likely already registered)', e as Error);
  }

  // Vertical A's trajectory SQLite needs a storage path — point it at the
  // extension's globalStorageUri. Enables B's history view to read sessions.
  try {
    setTrajectoryStoragePath(context.globalStorageUri.fsPath);
  } catch (e) {
    logger.warn('setTrajectoryStoragePath failed', e as Error);
  }

  // Telemetry: opt-in, local-only. Record the activation itself.
  recordTelemetry({ name: 'extension.activate', ts: new Date().toISOString() });
  logger.info(telemetryStatusMessage());

  // Vertical B: register the read_diagnostics tool (provider='extension').
  try {
    registerReadDiagnosticsTool();
    logger.info('read_diagnostics tool registered');
  } catch (e) {
    logger.warn('registerReadDiagnosticsTool failed', e as Error);
  }

  // Vertical B: shared workspace file watcher. A/C subscribe via onDidChangeFile.
  const fileWatcher = createWorkspaceFileWatcher();
  context.subscriptions.push({ dispose: () => disposeWorkspaceFileWatcher() });
  context.subscriptions.push(
    fileWatcher.onDidChangeFile(e => {
      logger.child('fs').info(`${e.kind}: ${vscode.workspace.asRelativePath(e.uri, false)}`);
      // §2.3 — invalidate Vertical C's repo map on any file change so the
      // agent's next skill activation re-indexes the workspace.
      const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (wsRoot) {
        void getRepoMap()?.invalidate(wsRoot).catch(() => { /* best-effort */ });
      }
    })
  );

  // §1.3 + §2.8 — load C's skills, configure the router (+bridge) and the
  // repo map. The bridge and repo map are lazy: configuring them only
  // primes the subprocesses, which start on the first route()/map() call.
  // Any failure here is non-fatal — route() returns a neutral decision and
  // the agent still runs in core-tools-only mode.
  const pythonDir = path.join(context.extensionPath, 'python');
  const venvPython = resolveVenvPython(pythonDir);
  context.subscriptions.push({
    dispose: () => { disposeBridge(); disposeRepoMap(); }
  });
  void setupSkillsAndRouter(
    context,
    logger,
    pythonDir,
    venvPython
  ).catch(e => logger.warn('setupSkillsAndRouter failed', e as Error));

  // Re-configure the router whenever the user tweaks any of its knobs.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(ev => {
      const touched =
        ev.affectsConfiguration('gemmaChatExp.skills.enabledDomains') ||
        ev.affectsConfiguration('gemmaChatExp.skills.routerTimeoutMs') ||
        ev.affectsConfiguration('gemmaChatExp.skills.routerAcceptThreshold') ||
        ev.affectsConfiguration('gemmaChatExp.skills.routerMinScore');
      if (touched) {
        void setupSkillsAndRouter(context, logger, pythonDir, venvPython)
          .catch(e => logger.warn('router re-config failed', e as Error));
      }
    })
  );

  // Pipe wire-level HTTP logs to the same Output channel.
  const wire = logger.child('wire');
  setWireLogger({
    debug: (m, ...d) => wire.info(m, ...d),
    warn: (m, ...d) => wire.warn(m, ...d)
  });

  // Funnel uncaught errors into the log so the user can find them even when
  // the webview is blank.
  process.on('uncaughtException', (err: Error) => logger.error('uncaughtException', err));
  process.on('unhandledRejection', (r: unknown) => logger.error('unhandledRejection', r));

  const provider = new ChatViewProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ChatViewProvider.viewId, provider, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );

  const artifactPanel = new ArtifactPanelProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ArtifactPanelProvider.viewId, artifactPanel, {
      webviewOptions: { retainContextWhenHidden: true }
    })
  );

  const historyProvider = new HistoryTreeProvider();
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider(HistoryTreeProvider.viewId, historyProvider)
  );

  // Keep the artifact panel attached to the current chat session + reveal it
  // when the agent emits `artifactCreated`. Also refresh the history view at
  // end-of-turn (phaseEnd / assistantEnd-like signal).
  artifactPanel.attachSession(provider.getCurrentSessionId());
  provider.onAgentEvent = (msg) => {
    if (msg.type === 'artifactCreated') {
      void artifactPanel.reveal(provider.getCurrentSessionId(), msg.path);
    }
    if (msg.type === 'phaseEnd') {
      historyProvider.refresh();
    }
  };

  // Fire-and-forget; onboarding gates itself via globalState.
  void maybeShowOnboarding(context);

  // Diff preview content providers for the edit-approval flow.
  registerDiffPreview(context);

  // Global "risk level" status-bar — see src/editor/riskLevel.ts.
  createRiskLevelStatusBar(context);

  const reg = (id: string, fn: (...a: unknown[]) => unknown) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, fn as (...a: unknown[]) => unknown));

  reg('gemmaChatExp.openChat', async () => {
    await vscode.commands.executeCommand('workbench.view.extension.gemmaChatExp');
    provider.focus();
  });

  reg('gemmaChatExp.newSession', () => {
    provider.newSession();
  });

  reg('gemmaChatExp.stop', () => {
    provider.cancel();
  });

  reg('gemmaChatExp.pickModel', async () => {
    const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
    const endpoint = cfg.get<string>('endpoint', 'http://localhost:11434');
    const apiStyle = cfg.get<ApiStyle>('apiStyle', 'ollama');
    const apiKey = cfg.get<string>('apiKey') || undefined;
    let models: string[] = [];
    try {
      models = await listModels(endpoint, apiStyle, apiKey);
    } catch (e) {
      vscode.window.showErrorMessage(humanize((e as Error).message));
      return;
    }
    if (!models.length) {
      vscode.window.showWarningMessage('No models returned by the server.');
      return;
    }
    const pick = await vscode.window.showQuickPick(models, { placeHolder: 'Select a model' });
    if (!pick) return;
    await cfg.update('model', pick, vscode.ConfigurationTarget.Global);
    provider.syncState();
  });

  reg('gemmaChatExp.showLogs', () => {
    getLogger().show();
  });

  reg('gemmaChatExp.debugDump', () => {
    const log = getLogger();
    log.show();
    log.info('────────── DEBUG DUMP ──────────');
    log.info(`Extension host loaded at: ${bootStamp}`);
    log.info(`VS Code version: ${vscode.version}`);
    log.info(`Process: pid=${process.pid} arch=${process.arch} platform=${process.platform}`);
    log.info(`Memory: ${JSON.stringify(process.memoryUsage())}`);
    log.info('Look above for [webview][boot:*] lines — those show webview init progress.');
    log.info('────────────────────────────────');
  });

  reg('gemmaChatExp.openArtifactPanel', () => {
    artifactPanel.focus();
  });

  reg('gemmaChatExp.openHistory', async () => {
    await vscode.commands.executeCommand('workbench.view.extension.gemmaChatExp');
    historyProvider.refresh();
    await vscode.commands.executeCommand(`${HistoryTreeProvider.viewId}.focus`);
  });

  reg('gemmaChatExp.refreshHistory', () => historyProvider.refresh());

  reg('gemmaChatExp.installSkill', () => runInstallSkillCommand(context.extensionPath));
  reg('gemmaChatExp.uninstallSkill', () => runUninstallSkillCommand(context.extensionPath));

  reg('gemmaChatExp.onboarding', () => runOnboarding());
  reg('gemmaChatExp.resetOnboarding', () => resetOnboarding(context));
  reg('gemmaChatExp.onboarding.checkEndpoint', () => checkEndpoint());
  reg('gemmaChatExp.onboarding.checkModel', () => checkModel());
  reg('gemmaChatExp.onboarding.pickPermissionMode', () => pickPermissionMode());
  reg('gemmaChatExp.onboarding.pickPersona', () => pickPersona());

  reg('gemmaChatExp.openSession', async (...args: unknown[]) => {
    const sessionId = typeof args[0] === 'string' ? args[0] : '';
    const { openSessionReplay } = await import('./editor/historyView');
    await openSessionReplay(sessionId, provider);
  });

  reg('gemmaChatExp.pickRiskLevel', () => pickRiskLevel());

  reg('gemmaChatExp.toggleAgent', async () => {
    const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
    const current = cfg.get<boolean>('agent.enableTools', false);
    await cfg.update('agent.enableTools', !current, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(
      `Agent mode ${!current ? 'enabled' : 'disabled'} (gemmaChatExp.agent.enableTools=${!current}).`
    );
    provider.syncState();
  });

  reg('gemmaChatExp.openTrajectory', async () => {
    const { openTrajectoryView } = await import('./agent/trajectory');
    await openTrajectoryView();
  });

  reg('gemmaChatExp.previewDiff', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('No active editor to diff against.');
      return;
    }
    const input = await vscode.window.showInputBox({
      prompt: 'Replacement text (the diff "new" side)',
      placeHolder: 'Paste the proposed content…',
      ignoreFocusOut: true
    });
    if (input == null) return;
    await showDiffAgainstFile(editor.document.uri.fsPath, input, `${editor.document.fileName} — preview`);
  });
}

export function deactivate(): void {
  /* nothing to clean up; VS Code disposes subscriptions automatically */
}

// ---- Vertical-C wiring helpers (§1.3, §2.8) -------------------------------

async function setupSkillsAndRouter(
  context: vscode.ExtensionContext,
  logger: ReturnType<typeof initLogger>,
  pythonDir: string,
  venvPython: string | undefined
): Promise<void> {
  const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const homeDir = os.homedir();
  const roots = defaultRoots({ repoRoot: context.extensionPath, homeDir, workspaceRoot });

  const { skills, errors } = await loadSkills(roots);
  setLoadedSkills(skills);
  logger.info(`loaded ${skills.length} skills (${errors.length} errors)`);
  for (const e of errors) logger.child('skills').warn(`${e.dir}: ${e.message}`);

  // Configure bridge first — router picks it up by reference via getBridge().
  configureBridge({
    pythonDir,
    venvPython,
    logger: logger.child('routerBridge'),
    requestTimeoutMs: cfg.get<number>('skills.routerTimeoutMs', 3000)
  });
  configureRouter({
    skills,
    bridge: getBridge(),
    enabledDomains: cfg.get<string[]>('skills.enabledDomains', []),
    remoteAcceptThreshold: cfg.get<number>('skills.routerAcceptThreshold', 0.55),
    ruleMinScore: cfg.get<number>('skills.routerMinScore', 1.0)
  });

  configureRepoMap({
    pythonDir,
    pythonPath: venvPython,
    logger: logger.child('repoMap')
  });
}

// Locate the Python venv created by `npm run setup-python`. Returns undefined
// if it's not set up yet — configureBridge/configureRepoMap will fall back to
// system python, and the subprocesses fail fast with a clear error if deps
// aren't installed.
function resolveVenvPython(pythonDir: string): string | undefined {
  const candidates = process.platform === 'win32'
    ? [path.join(pythonDir, '.venv', 'Scripts', 'python.exe')]
    : [path.join(pythonDir, '.venv', 'bin', 'python')];
  for (const p of candidates) {
    try {
      const fs = require('fs') as typeof import('fs');
      if (fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return undefined;
}

import * as vscode from 'vscode';
import { ChatViewProvider } from './chatView';
import { listModels, ApiStyle, setWireLogger } from './gemmaClient';
import { getLogger, initLogger } from './log';
import { humanize } from './humanErrors';

export function activate(context: vscode.ExtensionContext) {
  const logger = initLogger();
  const bootStamp = new Date().toISOString();
  logger.info(`Gemma Chat (experimental) activated — loaded ${bootStamp}`);
  logger.info(`VS Code ${vscode.version} · ${process.platform} · node ${process.version}`);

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
}

export function deactivate(): void {
  /* nothing to clean up; VS Code disposes subscriptions automatically */
}

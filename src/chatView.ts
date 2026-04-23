import * as vscode from 'vscode';
import * as path from 'path';
import { streamChat, ApiStyle } from './gemmaClient';
import { ChatMessage, OutMsg, Todo } from './types';
import { getLogger } from './log';
import { humanize } from './humanErrors';
import { runAgentTurn, deactivateAllActiveSkills, type PermissionMode } from './agent/agent';
import { Approvals } from './agent/approvals';
import { resolveGrammar } from './agent/grammar';
import { getTrajectory } from './agent/trajectory';
import { showDiffPreview } from './editor/diffPreview';

// Re-export so consumers per contracts.md §2.1 can import as `chatView.ts::OutMsg`.
export type { OutMsg, Todo };

// ===== Webview → extension message shapes =====
// Kept in lock-step with media/chat.js. If you add a new message type there,
// add a branch here too — the webview's handleMessage has a `default` that
// drops unknowns, so the server side is what enforces the contract.
type InMsg =
  | { type: 'ready' }
  | { type: 'send'; text: string }
  | { type: 'cancel' }
  | { type: 'newSession' }
  | { type: 'pickModel' }
  | { type: 'pickSession' }              // no-op in the experimental fork
  | { type: 'openSettings' }
  | { type: 'toggleApproval' }           // no-op (approvals aren't implemented here)
  | { type: 'approvalResponse'; id: string; approved: boolean }
  | { type: 'regenerate' }
  | { type: 'editMessage'; index: number; prevText?: string }
  | { type: 'mentionQuery'; query: string; id: string }
  | { type: 'openFile'; path: string; line?: number; column?: number }
  | { type: 'webviewDebug'; stage: string; detail?: string | null; t?: number }
  | { type: 'webviewError'; label?: string; message?: string; stack?: string };

const MODULE_LOAD_TIME = new Date().toISOString();

function newSessionId(): string {
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = 'gemmaChatExp.chatView';
  private view?: vscode.WebviewView;
  private messages: ChatMessage[] = [];
  private abortController: AbortController | null = null;
  private sessionTitle = 'New chat';
  private approvals = new Approvals(msg => this.post(msg as Record<string, unknown>));
  private sessionId = newSessionId();

  // Hook for Vertical B cross-cutting concerns (e.g., artifact panel reveal
  // on `artifactCreated`, history view refresh on session end). Extension.ts
  // wires this during activate(); ChatViewProvider invokes it alongside the
  // webview post for every agent-emitted OutMsg. Safe to leave undefined.
  public onAgentEvent?: (msg: OutMsg) => void;

  // Exposed so extension.ts and the history view can reveal the current
  // session in the artifact panel.
  public getCurrentSessionId(): string { return this.sessionId; }

  // Replay-mode state push — used by the history view to re-render a prior
  // session into the chat log. Read-only: we overwrite local messages and
  // let chat.js's handlers.state call replayMessages() to rebuild the DOM.
  public postReplayState(
    sessionId: string,
    messages: Array<{ role: 'user' | 'assistant' | 'tool' | 'system'; content: string; toolName?: string }>
  ): void {
    this.cancel();
    this.sessionId = sessionId;
    this.sessionTitle = `Replay: ${sessionId.slice(0, 12)}`;
    this.messages = messages.map(m => ({
      role: m.role,
      content: m.content,
      createdAt: Date.now()
    }));
    this.syncState();
    this.post({
      type: 'systemNote',
      text: `Replaying session ${sessionId} (${messages.length} messages) — read-only.`
    });
  }

  constructor(private readonly context: vscode.ExtensionContext) {}

  public focus(): void { this.view?.show?.(true); }

  public newSession(): void {
    this.cancel();
    this.messages = [];
    this.sessionTitle = 'New chat';
    this.sessionId = newSessionId();
    this.syncState();
  }

  public cancel(): void {
    try { this.abortController?.abort(); } catch { /* already */ }
    this.abortController = null;
    this.approvals.cancelAll();
    // Integration §1.2: tear down any skills auto-activated for this turn so
    // the next session starts with only core tools + no skill grammar.
    deactivateAllActiveSkills(msg => this.post(msg as Record<string, unknown>));
  }

  public syncState(): void {
    const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
    this.post({
      type: 'state',
      slashCommands: [],
      config: {
        model: cfg.get<string>('model', 'gemma2:2b'),
        contextWindow: cfg.get<number>('numCtx', 8192),
        approvalMode: 'n/a'
      },
      session: {
        title: this.sessionTitle,
        todos: [],
        estimatedContextTokens: this.approxContextTokens()
      },
      messages: this.messages.map((m, index) => ({
        role: m.role,
        content: m.content,
        index
      }))
    });
  }

  resolveWebviewView(webview: vscode.WebviewView): void {
    const log = getLogger().child('chatView');
    log.info('resolveWebviewView: starting');
    this.view = webview;
    const mediaDir = vscode.Uri.file(path.join(this.context.extensionPath, 'media'));
    webview.webview.options = {
      enableScripts: true,
      localResourceRoots: [mediaDir]
    };
    try {
      webview.webview.html = this.render(webview.webview);
      log.info(`resolveWebviewView: html set (${webview.webview.html.length} chars)`);
    } catch (e) {
      log.error('resolveWebviewView: render() threw', e as Error);
      webview.webview.html =
        `<html><body><pre style="color:#f55;padding:12px">Webview HTML failed to render.\n\n${
          String((e as Error).message || e).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]!))
        }</pre></body></html>`;
      return;
    }
    webview.webview.onDidReceiveMessage((msg: InMsg) => this.handle(msg));
    webview.onDidChangeVisibility(() => log.info(`visibility changed: visible=${webview.visible}`));
    webview.onDidDispose(() => log.info('webview disposed'));
  }

  // ─── internals ─────────────────────────────────────────────────────

  private post(msg: Record<string, unknown>): void {
    this.view?.webview.postMessage(msg);
  }

  private approxContextTokens(): number {
    // 4-char heuristic — good enough for the progress bar.
    let chars = 0;
    for (const m of this.messages) chars += m.content.length;
    return Math.ceil(chars / 4);
  }

  private async handle(msg: InMsg): Promise<void> {
    try {
      await this.handleInner(msg);
    } catch (e) {
      const err = e as Error;
      getLogger().error(`handle(${msg.type}) failed`, err);
      this.post({ type: 'error', text: `Handler error (${msg.type}): ${err.message || String(err)}` });
      this.post({ type: 'done' });
    }
  }

  private async handleInner(msg: InMsg): Promise<void> {
    switch (msg.type) {
      case 'webviewDebug': {
        getLogger().child('webview').info(`[boot:${msg.stage}]${msg.detail ? ' ' + msg.detail : ''}`);
        return;
      }
      case 'webviewError': {
        getLogger().child('webview').error(`[err:${msg.label || 'unknown'}] ${msg.message || ''}${msg.stack ? '\n' + msg.stack : ''}`);
        return;
      }
      case 'ready':
        getLogger().child('chatView').info('webview posted ready');
        this.syncState();
        this.post({
          type: 'systemNote',
          text: `[gemma-chat] webview ready · extension host loaded ${MODULE_LOAD_TIME}`
        });
        return;

      case 'newSession':
        this.newSession();
        return;

      case 'cancel':
        this.cancel();
        this.post({ type: 'systemNote', text: 'Cancelled.' });
        this.post({ type: 'done' });
        return;

      case 'pickModel':
        await vscode.commands.executeCommand('gemmaChatExp.pickModel');
        return;

      case 'openSettings':
        await vscode.commands.executeCommand('workbench.action.openSettings', 'gemmaChatExp');
        return;

      case 'send':
        await this.sendMessage(msg.text);
        return;

      case 'regenerate':
        await this.regenerateLast();
        return;

      case 'approvalResponse':
        this.approvals.resolve(msg.id, !!msg.approved);
        return;

      case 'pickSession':
      case 'toggleApproval':
      case 'editMessage':
      case 'mentionQuery':
      case 'openFile':
        // Not implemented in the experimental fork. Silently accepted so the
        // webview can keep a stable outgoing protocol.
        if (msg.type === 'mentionQuery') {
          this.post({ type: 'mentionResults', id: msg.id, files: [] });
        }
        return;
    }
  }

  private async sendMessage(text: string): Promise<void> {
    const trimmed = (text || '').trim();
    if (!trimmed) return;

    const cfg = vscode.workspace.getConfiguration('gemmaChatExp');
    const enableTools = cfg.get<boolean>('agent.enableTools', false);

    this.post({ type: 'userMessage', text: trimmed });

    this.cancel();
    this.abortController = new AbortController();

    this.post({ type: 'assistantStart' });

    if (enableTools) {
      await this.sendAgentTurn(trimmed, cfg);
    } else {
      await this.sendChatOnly(trimmed, cfg);
    }
  }

  private async sendChatOnly(trimmed: string, cfg: vscode.WorkspaceConfiguration): Promise<void> {
    const userMsg: ChatMessage = { role: 'user', content: trimmed, createdAt: Date.now() };
    this.messages.push(userMsg);

    const endpoint = cfg.get<string>('endpoint', 'http://localhost:11434');
    const apiStyle = cfg.get<ApiStyle>('apiStyle', 'ollama');
    const apiKey = cfg.get<string>('apiKey') || undefined;
    const model = cfg.get<string>('model', 'gemma2:2b');
    const temperature = cfg.get<number>('temperature', 0.7);
    const topP = cfg.get<number>('topP', 0.9);
    const numCtx = cfg.get<number>('numCtx', 8192);
    const systemPrompt = cfg.get<string>('systemPrompt', '').trim();
    const toSend: ChatMessage[] = systemPrompt
      ? [{ role: 'system', content: systemPrompt, createdAt: Date.now() }, ...this.messages]
      : this.messages;

    try {
      const result = await streamChat({
        endpoint,
        apiStyle,
        apiKey,
        model,
        temperature,
        topP,
        numCtx,
        messages: toSend,
        signal: this.abortController!.signal,
        onToken: t => this.post({ type: 'assistantToken', text: t })
      });
      const finalText = result.text || '';
      this.messages.push({ role: 'assistant', content: finalText, createdAt: Date.now() });
      this.post({ type: 'assistantEnd', text: finalText });
      this.post({ type: 'done' });
      this.syncState();
    } catch (e) {
      this.reportStreamError(e as Error);
    } finally {
      this.abortController = null;
    }
  }

  private async sendAgentTurn(trimmed: string, cfg: vscode.WorkspaceConfiguration): Promise<void> {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || process.cwd();
    const endpoint = cfg.get<string>('endpoint', 'http://localhost:11434');
    const apiStyle = cfg.get<ApiStyle>('apiStyle', 'ollama');
    const apiKey = cfg.get<string>('apiKey') || undefined;
    const model = cfg.get<string>('model', 'gemma2:2b');
    const temperature = cfg.get<number>('temperature', 0.7);
    const topP = cfg.get<number>('topP', 0.9);
    const numCtx = cfg.get<number>('numCtx', 8192);
    const systemPrompt = cfg.get<string>('systemPrompt', '').trim();
    const maxIterations = cfg.get<number>('agent.maxIterations', 30);
    const permissionMode = cfg.get<PermissionMode>('agent.permissionMode', 'approve-all');
    const enableGrammar = cfg.get<boolean>('agent.enableGrammar', false);
    const grammarPath = cfg.get<string>('agent.grammarPath', '').trim();
    const autoShowDiff = cfg.get<boolean>('editor.autoShowDiff', true);
    const feedDiagnostics = cfg.get<boolean>('editor.feedDiagnostics', true);
    const activePersona = cfg.get<string>('skills.activePersona', '').trim();
    const compactionThresholdPercent = cfg.get<number>('agent.compactionThresholdPercent', 70);
    const maxStreamChars = cfg.get<number>('agent.maxStreamChars', 24000);
    const proseBudgetChars = cfg.get<number>('agent.proseBudgetChars', 1800);

    const grammarCtx = await resolveGrammar({ enableGrammar, grammarPath: grammarPath || undefined });
    if (grammarCtx.warning) {
      this.post({ type: 'systemNote', kind: 'warn', text: grammarCtx.warning });
    }
    if (enableGrammar && apiStyle !== 'openai') {
      this.post({
        type: 'systemNote',
        kind: 'warn',
        text: `Grammar is enabled but apiStyle=${apiStyle}. Only apiStyle=openai (llama.cpp) honors GBNF — falling back to prompt engineering.`
      });
    }

    const historyWithoutLatest = [...this.messages];

    try {
      const result = await runAgentTurn({
        message: trimmed,
        history: historyWithoutLatest,
        workspaceRoot,
        sessionId: this.sessionId,
        signal: this.abortController!.signal,
        emit: msg => {
          this.post(msg as Record<string, unknown>);
          // Tee agent events to extension-host subscribers (e.g., the artifact
          // panel). Hook failures must not break the agent loop.
          if (this.onAgentEvent) {
            try { this.onAgentEvent(msg as OutMsg); }
            catch (e) { getLogger().warn('onAgentEvent threw', e as Error); }
          }
        },
        approvals: this.approvals,
        userSystemPrompt: systemPrompt || undefined,
        streamConfig: {
          endpoint, apiStyle, apiKey, model, temperature, topP, numCtx,
          grammar: grammarCtx.grammar || undefined,
          maxStreamChars,
          proseBudgetChars
        },
        activePersona: activePersona || undefined,
        enableRouter: true,
        autoShowDiff,
        feedDiagnostics,
        previewEdit: req => showDiffPreview({
          path: req.path,
          oldText: req.oldText,
          newText: req.newText,
          title: req.title
        }),
        onAssistantToken: t => this.post({ type: 'assistantToken', text: t }),
        maxIterations,
        permissionMode,
        compactionThresholdPercent,
        trajectory: getTrajectory(this.context.globalStorageUri.fsPath)
      });
      this.messages.push(...result.appendMessages);
      this.post({ type: 'assistantEnd', text: result.finalText });
      this.post({ type: 'done' });
      this.syncState();
    } catch (e) {
      this.reportStreamError(e as Error);
    } finally {
      this.abortController = null;
    }
  }

  private reportStreamError(err: Error): void {
    const msg = err.message || String(err);
    if (this.abortController?.signal.aborted) {
      this.post({ type: 'systemNote', text: 'Cancelled.' });
    } else {
      getLogger().error('streamChat/agent failed', err);
      this.post({ type: 'error', text: humanize(msg) });
    }
    this.post({ type: 'done' });
  }

  private async regenerateLast(): Promise<void> {
    // Drop the last assistant message (if any) and replay the most recent
    // user message. Matches the existing "regen" button in chat.js without
    // implementing editable history.
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i].role === 'assistant') {
        this.messages.splice(i, 1);
        break;
      }
    }
    // Find the most recent user turn and resend.
    let lastUser: ChatMessage | undefined;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      if (this.messages[i].role === 'user') { lastUser = this.messages[i]; break; }
    }
    if (!lastUser) return;
    // Pop it; sendMessage will re-append.
    this.messages = this.messages.filter(m => m !== lastUser);
    this.syncState();
    await this.sendMessage(lastUser.content);
  }

  private render(webview: vscode.Webview): string {
    const mediaDir = vscode.Uri.file(path.join(this.context.extensionPath, 'media'));
    const bust = (fname: string): string => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const fsSync = require('fs') as typeof import('fs');
        const stat = fsSync.statSync(path.join(this.context.extensionPath, 'media', fname));
        return `?v=${stat.mtimeMs.toString(36)}`;
      } catch {
        return `?v=${Date.now().toString(36)}`;
      }
    };
    const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaDir, 'chat.css')).toString() + bust('chat.css');
    const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(mediaDir, 'chat.js')).toString() + bust('chat.js');
    const nonce = Math.random().toString(36).slice(2);
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src ${webview.cspSource} 'nonce-${nonce}'; img-src ${webview.cspSource} data:;">
<link rel="stylesheet" href="${cssUri}">
<title>Gemma Chat (experimental)</title>
</head>
<body>
  <header class="header">
    <span class="brand" id="sessionLabel">New chat</span>
    <span class="spacer"></span>
    <button id="sessionBtn" class="icon" title="Switch chat" aria-label="Switch chat" style="display:none">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4h11M2.5 8h11M2.5 12h7"/></svg>
    </button>
    <button id="newBtn" class="icon" title="New chat" aria-label="New chat">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3v10M3 8h10"/></svg>
    </button>
    <button id="stopBtn" class="icon" title="Stop" aria-label="Stop">
      <svg viewBox="0 0 16 16" fill="currentColor"><rect x="4" y="4" width="8" height="8" rx="1.2"/></svg>
    </button>
    <button id="settingsBtn" class="icon" title="Settings" aria-label="Settings">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><circle cx="8" cy="8" r="2"/><path d="M8 1.5v1.8M8 12.7v1.8M14.5 8h-1.8M3.3 8H1.5M12.6 3.4l-1.3 1.3M4.7 11.3l-1.3 1.3M12.6 12.6l-1.3-1.3M4.7 4.7L3.4 3.4"/></svg>
    </button>
    <button id="modelBtn" class="pill" title="Model"><span id="modelLabel">—</span></button>
    <button id="approvalBtn" class="pill" title="Approval mode" style="display:none"><span id="approvalLabel">—</span></button>
  </header>

  <div id="todoPanel" class="todo-panel hidden"></div>

  <section id="log" class="log" role="log" aria-live="polite"></section>

  <div id="statusBar" class="status-bar hidden" role="status" aria-live="polite">
    <span class="spinner" aria-hidden="true"></span>
    <span id="statusText" class="status-text">Thinking…</span>
    <button id="statusCancel" class="ghost" type="button">Stop</button>
  </div>

  <div id="tokenBar" class="token-bar">
    <span id="tokenLabel" class="label">0 / 8k</span>
    <div class="bar"><div id="tokenFill" class="fill"></div></div>
  </div>

  <footer class="composer">
    <div id="mentionMenu" class="mention-menu hidden"></div>
    <div class="input-wrap">
      <textarea id="input" rows="1" placeholder="Message Gemma…"></textarea>
      <button id="sendBtn" class="primary" title="Send" aria-label="Send">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M4 7l4-4 4 4"/></svg>
      </button>
    </div>
    <div class="composer-row">
      <span class="hint"><kbd>Enter</kbd> to send · <kbd>Shift+Enter</kbd> for a new line</span>
    </div>
  </footer>

  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }
}

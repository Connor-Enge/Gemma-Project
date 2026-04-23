// Vertical B — artifact panel webview.
// See delivery-plan-three-verticals.md §5.1. Weeks 1 (scaffold) → 4 (MVP).
//
// Lives in a separate webview from chat.js (the chat webview is frozen under
// its 11 safety invariants). This panel:
//   - Watches `.agent/artifacts/<sessionId>/manifest.json`.
//   - Lists artifacts with preview metadata.
//   - Renders markdown and images inline (vanilla JS, no bundler).
//   - Will render PDF / DOCX / XLSX in Week 6 once pdfjs / mammoth / xlsx
//     are wired through a bundler (see docs/editor-artifact-panel.md).
//   - Opens automatically when `reveal()` is called by extension.ts in
//     response to an `artifactCreated` agent event.

import * as vscode from 'vscode';
import * as path from 'path';
import {
  ARTIFACT_DIR,
  MANIFEST_FILENAME,
  type ArtifactEntry,
  type ArtifactManifest
} from './artifactManifest';
import { renderDocx, renderXlsx } from './artifactRichPreview';

interface OutgoingState {
  type: 'state';
  sessionId: string | null;
  workspaceRoot: string | null;
  artifacts: ArtifactEntry[];
  highlightPath?: string;
}

interface OutgoingPreview {
  type: 'preview';
  path: string;
  kind: string;
  mode: 'markdown' | 'image' | 'text' | 'html' | 'unsupported';
  body?: string;        // for markdown/text/html/unsupported
  resourceUri?: string; // for image (asWebviewUri)
  note?: string;        // optional hint shown under the preview header
}

type OutgoingMsg = OutgoingState | OutgoingPreview;

interface IncomingMsg {
  type: 'ready' | 'selectArtifact';
  path?: string;
}

const PREVIEW_MAX_BYTES = 5 * 1024 * 1024;
const ARTIFACT_LIST_MAX = 200;

export class ArtifactPanelProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = 'gemmaChatExp.artifactPanel';

  private view?: vscode.WebviewView;
  private currentSessionId: string | null = null;
  private manifestWatcher?: vscode.FileSystemWatcher;
  private readonly watcherDisposables: vscode.Disposable[] = [];

  constructor(private readonly context: vscode.ExtensionContext) {}

  public focus(): void { this.view?.show?.(true); }

  // Called from extension.ts in response to an artifactCreated OutMsg.
  public async reveal(sessionId: string, highlightPath?: string): Promise<void> {
    if (sessionId && sessionId !== this.currentSessionId) {
      this.attachSession(sessionId);
    }
    this.focus();
    await this.pushState(highlightPath);
  }

  public attachSession(sessionId: string): void {
    this.currentSessionId = sessionId;
    this.resetManifestWatcher();
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) return;
    const pattern = new vscode.RelativePattern(
      folder,
      `${ARTIFACT_DIR}/${sessionId}/${MANIFEST_FILENAME}`
    );
    this.manifestWatcher = vscode.workspace.createFileSystemWatcher(pattern);
    this.watcherDisposables.push(
      this.manifestWatcher,
      this.manifestWatcher.onDidCreate(() => void this.pushState()),
      this.manifestWatcher.onDidChange(() => void this.pushState()),
      this.manifestWatcher.onDidDelete(() => void this.pushState())
    );
  }

  private resetManifestWatcher(): void {
    for (const d of this.watcherDisposables) {
      try { d.dispose(); } catch { /* best-effort */ }
    }
    this.watcherDisposables.length = 0;
    this.manifestWatcher = undefined;
  }

  resolveWebviewView(webview: vscode.WebviewView): void {
    this.view = webview;
    const mediaDir = vscode.Uri.file(path.join(this.context.extensionPath, 'media'));
    const folder = vscode.workspace.workspaceFolders?.[0];
    const roots = [mediaDir];
    if (folder) roots.push(folder.uri);
    webview.webview.options = { enableScripts: true, localResourceRoots: roots };
    webview.webview.html = this.renderHtml(webview.webview);
    webview.webview.onDidReceiveMessage((m: IncomingMsg) => {
      if (m.type === 'ready') void this.pushState();
      else if (m.type === 'selectArtifact' && typeof m.path === 'string') {
        void this.pushPreview(m.path);
      }
    });
    webview.onDidDispose(() => this.resetManifestWatcher());
  }

  private post(msg: OutgoingMsg): void { this.view?.webview.postMessage(msg); }

  private async loadManifest(): Promise<ArtifactManifest | null> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder || !this.currentSessionId) return null;
    const uri = vscode.Uri.joinPath(
      folder.uri,
      ARTIFACT_DIR,
      this.currentSessionId,
      MANIFEST_FILENAME
    );
    try {
      const buf = await vscode.workspace.fs.readFile(uri);
      const json = new TextDecoder('utf-8').decode(buf);
      const parsed = JSON.parse(json) as ArtifactManifest;
      return parsed;
    } catch {
      return null;
    }
  }

  private async pushState(highlightPath?: string): Promise<void> {
    const manifest = await this.loadManifest();
    const folder = vscode.workspace.workspaceFolders?.[0];
    const artifacts = (manifest?.artifacts ?? []).slice(0, ARTIFACT_LIST_MAX);
    this.post({
      type: 'state',
      sessionId: this.currentSessionId,
      workspaceRoot: folder?.uri.fsPath ?? null,
      artifacts,
      highlightPath
    });
  }

  private async pushPreview(artifactRelPath: string): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder || !this.currentSessionId) return;
    const fileUri = vscode.Uri.joinPath(
      folder.uri,
      ARTIFACT_DIR,
      this.currentSessionId,
      artifactRelPath
    );
    let stat: vscode.FileStat | null = null;
    try {
      stat = await vscode.workspace.fs.stat(fileUri);
    } catch {
      stat = null;
    }
    if (!stat) {
      this.post({
        type: 'preview',
        path: artifactRelPath,
        kind: '',
        mode: 'unsupported',
        body: `File not found: ${artifactRelPath}`
      });
      return;
    }
    if (stat.size > PREVIEW_MAX_BYTES) {
      this.post({
        type: 'preview',
        path: artifactRelPath,
        kind: '',
        mode: 'unsupported',
        body: `File too large to preview (${stat.size} bytes > ${PREVIEW_MAX_BYTES}). Open it from the workspace.`
      });
      return;
    }
    const ext = path.extname(artifactRelPath).toLowerCase();
    if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.gif' || ext === '.webp' || ext === '.svg') {
      const resourceUri = this.view!.webview.asWebviewUri(fileUri).toString();
      this.post({ type: 'preview', path: artifactRelPath, kind: ext.slice(1), mode: 'image', resourceUri });
      return;
    }
    if (ext === '.md' || ext === '.markdown' || ext === '.txt' || ext === '.json' || ext === '.yaml' || ext === '.yml' || ext === '.csv') {
      const buf = await vscode.workspace.fs.readFile(fileUri);
      const body = new TextDecoder('utf-8').decode(buf);
      const mode = ext === '.md' || ext === '.markdown' ? 'markdown' : 'text';
      this.post({ type: 'preview', path: artifactRelPath, kind: ext.slice(1), mode, body });
      return;
    }
    if (ext === '.docx') {
      const buf = await vscode.workspace.fs.readFile(fileUri);
      const rich = await renderDocx(buf);
      if (rich) {
        this.post({
          type: 'preview',
          path: artifactRelPath,
          kind: 'docx',
          mode: rich.mode === 'html' ? 'html' : 'text',
          body: rich.body,
          note: rich.note
        });
        return;
      }
      this.post({
        type: 'preview',
        path: artifactRelPath,
        kind: 'docx',
        mode: 'unsupported',
        body: 'DOCX preview requires the optional dependency "mammoth". Run `npm install` to enable.'
      });
      return;
    }
    if (ext === '.xlsx' || ext === '.xls' || ext === '.xlsm') {
      const buf = await vscode.workspace.fs.readFile(fileUri);
      const rich = await renderXlsx(buf);
      if (rich) {
        this.post({
          type: 'preview',
          path: artifactRelPath,
          kind: ext.slice(1),
          mode: rich.mode === 'html' ? 'html' : 'text',
          body: rich.body,
          note: rich.note
        });
        return;
      }
      this.post({
        type: 'preview',
        path: artifactRelPath,
        kind: ext.slice(1),
        mode: 'unsupported',
        body: 'Spreadsheet preview requires the optional dependency "xlsx". Run `npm install` to enable.'
      });
      return;
    }
    if (ext === '.pdf') {
      // pdfjs-dist needs a bundler to reach the webview — tracked in
      // docs/editor-artifact-panel.md. Until then, surface a clear hint.
      this.post({
        type: 'preview',
        path: artifactRelPath,
        kind: 'pdf',
        mode: 'unsupported',
        body:
          'PDF preview is disabled until the artifact-panel webview bundles pdfjs-dist (see docs/editor-artifact-panel.md §Bundler). Open the file from the workspace to view.'
      });
      return;
    }
    this.post({
      type: 'preview',
      path: artifactRelPath,
      kind: ext.slice(1) || 'unknown',
      mode: 'unsupported',
      body: `Preview not implemented for "${ext || '(no extension)'}". Open the file from the workspace.`
    });
  }

  private renderHtml(webview: vscode.Webview): string {
    const nonce = Math.random().toString(36).slice(2);
    const cspSource = webview.cspSource;
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${cspSource} data: blob:;">
<title>Artifacts</title>
<style>
  :root {
    color-scheme: light dark;
    --pad: 10px;
  }
  html, body { height: 100%; margin: 0; }
  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    display: grid;
    grid-template-rows: auto 1fr;
  }
  header {
    padding: var(--pad);
    border-bottom: 1px solid var(--vscode-panel-border);
  }
  .main {
    display: grid;
    grid-template-rows: 40% 60%;
    min-height: 0;
  }
  ul.list { list-style: none; margin: 0; padding: 0; overflow: auto; border-bottom: 1px solid var(--vscode-panel-border); }
  ul.list li {
    padding: 6px 10px;
    border-bottom: 1px solid var(--vscode-panel-border);
    cursor: pointer;
  }
  ul.list li:hover { background: var(--vscode-list-hoverBackground); }
  ul.list li.selected, ul.list li.highlight { background: var(--vscode-list-activeSelectionBackground); color: var(--vscode-list-activeSelectionForeground); }
  ul.list li .name { font-weight: 600; display: block; }
  ul.list li .meta { opacity: 0.7; font-size: 11px; }
  .preview { overflow: auto; padding: var(--pad); }
  .preview img { max-width: 100%; height: auto; }
  .preview pre { white-space: pre-wrap; word-break: break-word; background: var(--vscode-textCodeBlock-background); padding: 8px; border-radius: 3px; }
  .hint { opacity: 0.65; font-size: 12px; }
  .empty { padding: 20px; opacity: 0.7; }
</style>
</head>
<body>
  <header role="banner">
    <div id="sessionLabel" aria-live="polite"><span class="hint">No session attached yet.</span></div>
  </header>
  <div class="main">
    <ul id="list" class="list" role="listbox" aria-label="Artifacts" tabindex="0"></ul>
    <div id="preview" class="preview" role="region" aria-label="Artifact preview" aria-live="polite"><div class="empty">Select an artifact to preview.</div></div>
  </div>
  <script nonce="${nonce}">
    (function () {
      'use strict';
      var vscode = acquireVsCodeApi();
      var listEl = document.getElementById('list');
      var previewEl = document.getElementById('preview');
      var sessionLabel = document.getElementById('sessionLabel');
      var current = { artifacts: [], selected: null };

      function escapeHtml(s) {
        return String(s == null ? '' : s)
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      }

      // Tiny markdown (same subset as chat.js: fenced code, **bold**, \`inline\`, paragraphs).
      function renderMarkdown(src) {
        var MAX = 65536;
        if (src.length > MAX) src = src.slice(0, MAX) + '\\n\\n… [truncated for display] …';
        var fence = /\`\`\`([A-Za-z0-9_+\\-.]*)\\n([\\s\\S]*?)\`\`\`/g;
        var parts = [], last = 0, m;
        while ((m = fence.exec(src)) !== null) {
          if (m.index > last) parts.push({ type: 'p', text: src.slice(last, m.index) });
          parts.push({ type: 'code', lang: m[1] || '', body: m[2] });
          last = m.index + m[0].length;
        }
        if (last < src.length) parts.push({ type: 'p', text: src.slice(last) });
        var out = [];
        for (var i = 0; i < parts.length; i++) {
          var part = parts[i];
          if (part.type === 'code') {
            out.push('<pre><code>' + escapeHtml(part.body) + '</code></pre>');
          } else if (part.text.trim()) {
            var body = escapeHtml(part.text);
            body = body.replace(/\`([^\`\\n]+)\`/g, function (_m, c) { return '<code>' + c + '</code>'; });
            body = body.replace(/\\*\\*([^*\\n]+)\\*\\*/g, '<strong>$1</strong>');
            var paras = body.split(/\\n{2,}/);
            for (var j = 0; j < paras.length; j++) {
              if (!paras[j].length) continue;
              out.push('<p>' + paras[j].replace(/\\n/g, '<br>') + '</p>');
            }
          }
        }
        return out.join('');
      }

      function renderList(artifacts, highlightPath) {
        listEl.innerHTML = '';
        if (!artifacts || !artifacts.length) {
          var li = document.createElement('li');
          li.className = 'empty';
          li.textContent = 'No artifacts yet for this session.';
          listEl.appendChild(li);
          return;
        }
        for (var i = 0; i < artifacts.length; i++) {
          var a = artifacts[i];
          var li = document.createElement('li');
          li.dataset.path = a.path;
          li.setAttribute('role', 'option');
          li.setAttribute('tabindex', i === 0 ? '0' : '-1');
          li.setAttribute('aria-label', a.path + ' (' + a.kind + ', from skill ' + (a.skill || 'unknown') + ')');
          if (highlightPath && a.path === highlightPath) {
            li.classList.add('highlight', 'selected');
            li.setAttribute('aria-selected', 'true');
          }
          var name = document.createElement('span'); name.className = 'name'; name.textContent = a.path;
          var meta = document.createElement('span'); meta.className = 'meta';
          meta.textContent = a.kind + ' · ' + (a.skill || 'unknown skill') + ' · ' + a.createdAt;
          li.appendChild(name);
          li.appendChild(meta);
          (function (p, el) {
            function activate() {
              var items = listEl.querySelectorAll('li');
              for (var k = 0; k < items.length; k++) {
                items[k].classList.remove('selected');
                items[k].setAttribute('aria-selected', 'false');
                items[k].setAttribute('tabindex', '-1');
              }
              el.classList.add('selected');
              el.setAttribute('aria-selected', 'true');
              el.setAttribute('tabindex', '0');
              el.focus();
              vscode.postMessage({ type: 'selectArtifact', path: p });
            }
            el.addEventListener('click', activate);
            el.addEventListener('keydown', function (ev) {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                activate();
              }
            });
          })(a.path, li);
          listEl.appendChild(li);
        }
        if (highlightPath) {
          // Trigger preview automatically for the highlighted item.
          vscode.postMessage({ type: 'selectArtifact', path: highlightPath });
        }
      }

      function renderPreview(msg) {
        previewEl.innerHTML = '';
        var header = document.createElement('div');
        header.className = 'hint';
        header.textContent = msg.path + ' — ' + msg.kind;
        previewEl.appendChild(header);
        var body = document.createElement('div');
        if (msg.mode === 'markdown') {
          body.innerHTML = renderMarkdown(String(msg.body || ''));
        } else if (msg.mode === 'html') {
          // Decoded by the extension host (mammoth/xlsx) — already capped at
          // 1 MB in artifactRichPreview. We accept the resulting HTML as-is;
          // CSP still blocks scripts so this can't execute code.
          body.innerHTML = String(msg.body || '');
        } else if (msg.mode === 'image') {
          var img = document.createElement('img');
          img.src = msg.resourceUri;
          img.alt = msg.path;
          body.appendChild(img);
        } else if (msg.mode === 'text') {
          var pre = document.createElement('pre');
          pre.textContent = String(msg.body || '');
          body.appendChild(pre);
        } else {
          var note = document.createElement('div');
          note.className = 'hint';
          note.textContent = String(msg.body || 'Unsupported preview.');
          body.appendChild(note);
        }
        previewEl.appendChild(body);
      }

      window.addEventListener('message', function (ev) {
        var m = ev.data;
        if (!m || typeof m !== 'object') return;
        if (m.type === 'state') {
          current.artifacts = m.artifacts || [];
          if (m.sessionId) {
            sessionLabel.textContent = 'Session: ' + m.sessionId + ' · ' + current.artifacts.length + ' artifact(s)';
          } else {
            sessionLabel.innerHTML = '<span class="hint">No session attached yet.</span>';
          }
          renderList(current.artifacts, m.highlightPath);
        } else if (m.type === 'preview') {
          renderPreview(m);
        }
      });

      vscode.postMessage({ type: 'ready' });
    })();
  </script>
</body>
</html>`;
  }
}

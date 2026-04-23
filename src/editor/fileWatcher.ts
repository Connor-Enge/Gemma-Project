// Vertical B — workspace file watcher.
// See delivery-plan-three-verticals.md §5.1 Week 3.
//
// Broadcasts FS changes to subscribers (Vertical A: cache invalidate on
// read-file results; Vertical C: repo-map invalidate). Single shared watcher
// per extension activation — consumers use onDidChangeFile().

import * as vscode from 'vscode';

export type FileEventKind = 'create' | 'change' | 'delete';

export interface FileEvent {
  uri: vscode.Uri;
  kind: FileEventKind;
}

export type FileEventListener = (e: FileEvent) => void;

// Paths we don't care about: node_modules, output dirs, dot-dirs.
// The glob excludes are baked into the watcher itself — VS Code still
// reports them, so we filter in the dispatch.
const IGNORED_SEGMENTS = new Set([
  'node_modules',
  'out',
  'out-test',
  'dist',
  '.git',
  '.vscode-test',
  '.agent'        // our own artifacts dir — don't recurse on our own writes
]);

function shouldIgnore(uri: vscode.Uri): boolean {
  const p = uri.fsPath;
  for (const seg of IGNORED_SEGMENTS) {
    if (p.includes(`${seg}`)) {
      // Segment match — but only if it's a path component, not a substring.
      const parts = p.split(/[\\/]/);
      if (parts.includes(seg)) return true;
    }
  }
  return false;
}

export interface WorkspaceFileWatcher extends vscode.Disposable {
  onDidChangeFile(listener: FileEventListener): vscode.Disposable;
}

class WorkspaceFileWatcherImpl implements WorkspaceFileWatcher {
  private readonly watcher: vscode.FileSystemWatcher;
  private readonly emitter = new vscode.EventEmitter<FileEvent>();
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor() {
    // Watch all files in the workspace. `**/*` is the canonical pattern.
    this.watcher = vscode.workspace.createFileSystemWatcher('**/*');
    this.subscriptions.push(
      this.watcher,
      this.watcher.onDidCreate(uri => this.dispatch({ uri, kind: 'create' })),
      this.watcher.onDidChange(uri => this.dispatch({ uri, kind: 'change' })),
      this.watcher.onDidDelete(uri => this.dispatch({ uri, kind: 'delete' })),
      this.emitter
    );
  }

  private dispatch(e: FileEvent): void {
    if (shouldIgnore(e.uri)) return;
    this.emitter.fire(e);
  }

  onDidChangeFile(listener: FileEventListener): vscode.Disposable {
    return this.emitter.event(listener);
  }

  dispose(): void {
    for (const d of this.subscriptions) {
      try { d.dispose(); } catch { /* best-effort */ }
    }
    this.subscriptions.length = 0;
  }
}

let singleton: WorkspaceFileWatcherImpl | null = null;

export function createWorkspaceFileWatcher(): WorkspaceFileWatcher {
  if (!singleton) singleton = new WorkspaceFileWatcherImpl();
  return singleton;
}

export function disposeWorkspaceFileWatcher(): void {
  if (singleton) {
    singleton.dispose();
    singleton = null;
  }
}

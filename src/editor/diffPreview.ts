// Vertical B — diff preview wrapper.
// See delivery-plan-three-verticals.md §5.1. Week 2.
//
// Opens a real VS Code diff tab for a proposed edit (path, oldText, newText),
// so when Vertical A's editFile tool fires approvalRequest{kind:'edit'} the
// user first sees the diff in a familiar diff view. A calls showDiffPreview
// in-process (no contract changes) before emitting the approvalRequest.
//
// Implementation uses an untitled `vscode.diff` comparison backed by a
// custom TextDocumentContentProvider — avoids writing temp files to disk.

import * as vscode from 'vscode';
import * as path from 'path';

const SCHEME_OLD = 'gemma-diff-old';
const SCHEME_NEW = 'gemma-diff-new';

export interface DiffPreviewRequest {
  path: string;        // workspace-relative or absolute
  oldText: string;
  newText: string;
  title?: string;      // tab title; defaults to basename
}

interface StoredDoc {
  content: string;
  expiresAt: number;
}

// In-memory docs keyed by URI path. Expires after DIFF_TTL_MS so old previews
// don't balloon memory if the user keeps opening edits without closing tabs.
const DIFF_TTL_MS = 10 * 60 * 1000;
const docs = new Map<string, StoredDoc>();

class DiffContentProvider implements vscode.TextDocumentContentProvider {
  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  public readonly onDidChange = this._onDidChange.event;
  provideTextDocumentContent(uri: vscode.Uri): string {
    const key = `${uri.scheme}:${uri.path}`;
    const stored = docs.get(key);
    if (!stored) return '';
    return stored.content;
  }
  invalidate(uri: vscode.Uri): void { this._onDidChange.fire(uri); }
}

const oldProvider = new DiffContentProvider();
const newProvider = new DiffContentProvider();
let registered = false;
let registrations: vscode.Disposable[] = [];

export function registerDiffPreview(context: vscode.ExtensionContext): void {
  if (registered) return;
  registered = true;
  registrations.push(
    vscode.workspace.registerTextDocumentContentProvider(SCHEME_OLD, oldProvider),
    vscode.workspace.registerTextDocumentContentProvider(SCHEME_NEW, newProvider)
  );
  for (const d of registrations) context.subscriptions.push(d);
}

function sweepExpired(now: number): void {
  for (const [k, v] of docs) if (v.expiresAt < now) docs.delete(k);
}

function putDoc(scheme: string, key: string, content: string): vscode.Uri {
  sweepExpired(Date.now());
  const storeKey = `${scheme}:${key}`;
  docs.set(storeKey, { content, expiresAt: Date.now() + DIFF_TTL_MS });
  return vscode.Uri.parse(`${scheme}:${key}`);
}

export async function showDiffPreview(req: DiffPreviewRequest): Promise<void> {
  if (!registered) {
    throw new Error('diffPreview: registerDiffPreview(context) must run at activation before use');
  }
  const base = path.basename(req.path) || 'edit';
  // Key by path + a timestamp so repeat edits on the same file get distinct tabs.
  const key = `/${base}#${Date.now()}/${encodeURIComponent(req.path)}`;
  const oldUri = putDoc(SCHEME_OLD, key, req.oldText);
  const newUri = putDoc(SCHEME_NEW, key, req.newText);
  oldProvider.invalidate(oldUri);
  newProvider.invalidate(newUri);
  const title = req.title ?? `${base} — proposed edit`;
  await vscode.commands.executeCommand('vscode.diff', oldUri, newUri, title, { preview: true });
}

// Read the current file content as the "old" side — used when A only has
// newText (e.g., a pure replace) and the current file is the source of truth.
export async function showDiffAgainstFile(
  absPath: string,
  newText: string,
  title?: string
): Promise<void> {
  let oldText = '';
  try {
    const fileUri = vscode.Uri.file(absPath);
    const buf = await vscode.workspace.fs.readFile(fileUri);
    oldText = new TextDecoder('utf-8').decode(buf);
  } catch {
    // Treat missing files as new-file edits (old side empty).
  }
  await showDiffPreview({ path: absPath, oldText, newText, title });
}

export function disposeDiffPreviews(): void {
  docs.clear();
  for (const d of registrations) d.dispose();
  registrations = [];
  registered = false;
}

// Week 6: multi-file edit preview. Opens one vscode.diff tab per proposed
// edit so the user can switch between them natively before answering the
// single aggregate approvalRequest emitted by A. Order is preserved; the
// first tab becomes active.
export async function showMultiDiffPreview(
  requests: DiffPreviewRequest[]
): Promise<void> {
  if (!requests.length) return;
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i];
    const title = req.title ?? `${path.basename(req.path)} — proposed edit (${i + 1}/${requests.length})`;
    await showDiffPreview({ ...req, title });
  }
}

// Workspace-scoped path resolver for core tools.
// Every file-touching tool must route paths through resolveWithinWorkspace
// so that ../ escapes and absolute-path traversal are rejected uniformly.

import * as path from 'path';

export class PathOutsideWorkspaceError extends Error {
  constructor(public readonly requested: string, public readonly workspaceRoot: string) {
    super(`Path "${requested}" resolves outside workspace root "${workspaceRoot}"`);
    this.name = 'PathOutsideWorkspaceError';
  }
}

export function resolveWithinWorkspace(workspaceRoot: string, relOrAbs: string): string {
  if (!workspaceRoot) {
    throw new Error('resolveWithinWorkspace: workspaceRoot is required');
  }
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(root, relOrAbs);
  // Allow the root itself and anything strictly underneath it.
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new PathOutsideWorkspaceError(relOrAbs, workspaceRoot);
  }
  return resolved;
}

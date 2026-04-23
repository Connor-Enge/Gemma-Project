// Contract §4 — Artifacts (C writes, B reads).
// See contracts.md §4. Types only at Week 0; writer/reader implementations land later.

export interface ArtifactEntry {
  path: string;
  kind: string;
  skill: string;
  createdAt: string;
  previewText?: string;
}

export interface ArtifactManifest {
  sessionId: string;
  artifacts: ArtifactEntry[];
}

export const ARTIFACT_DIR = '.agent/artifacts';
export const MANIFEST_FILENAME = 'manifest.json';

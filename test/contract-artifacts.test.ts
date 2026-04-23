// Contract §4 — Artifacts.
// See contracts.md §4. Manifest shape + JSON round-trip.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  type ArtifactManifest,
  type ArtifactEntry,
  ARTIFACT_DIR,
  MANIFEST_FILENAME
} from '../src/editor/artifactManifest';

test('artifact path constants match the contract', () => {
  assert.equal(ARTIFACT_DIR, '.agent/artifacts');
  assert.equal(MANIFEST_FILENAME, 'manifest.json');
});

test('ArtifactManifest round-trips through JSON', () => {
  const original: ArtifactManifest = {
    sessionId: 'abc123',
    artifacts: [
      {
        path: '2026-04-21T14-30-22-proposal.docx',
        kind: 'document/docx',
        skill: 'docx',
        createdAt: '2026-04-21T14:30:22Z',
        previewText: 'Executive Summary...'
      }
    ]
  };
  const json = JSON.stringify(original);
  const parsed = JSON.parse(json) as ArtifactManifest;
  assert.deepEqual(parsed, original);
});

test('ArtifactEntry previewText is optional', () => {
  const e: ArtifactEntry = {
    path: 'out.md',
    kind: 'text/markdown',
    skill: 'note-taker',
    createdAt: '2026-04-21T00:00:00Z'
  };
  assert.equal(e.previewText, undefined);
});

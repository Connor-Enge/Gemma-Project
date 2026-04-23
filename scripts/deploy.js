#!/usr/bin/env node
/**
 * One-shot build + deploy.
 *
 * 1. Compiles TypeScript (runs `tsc -p ./`).
 * 2. Overwrites the user-installed extension folder
 *    (~/.vscode/extensions/local.gemma-coder-*) with:
 *       - out/        (freshly compiled JS)
 *       - media/      (webview assets)
 *       - package.json
 *
 * Why this exists: VS Code's extension host loads from the installed folder,
 * not from the source folder. Without this script, editing source has no
 * effect on the running extension until the .vsix is re-packaged and
 * re-installed — easy to forget. Run `npm run deploy` and a reload later
 * the changes are live.
 *
 * Safe to re-run any number of times. Exits non-zero on compile failure.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const SRC_ROOT = path.resolve(__dirname, '..');

function log(...a) {
  console.log('[deploy]', ...a);
}
function die(msg) {
  console.error('[deploy] FAIL:', msg);
  process.exit(1);
}

/** Find the installed extension folder. Matches any `local.gemma-*` folder in
 *  ~/.vscode/extensions. Returns the newest match by mtime. */
function findInstalledExtension() {
  const candidates = [
    path.join(os.homedir(), '.vscode', 'extensions'),
    path.join(os.homedir(), '.vscode-insiders', 'extensions'),
    path.join(os.homedir(), '.vscode-server', 'extensions')
  ].filter(p => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  });
  if (!candidates.length) return null;
  const matches = [];
  for (const root of candidates) {
    for (const entry of fs.readdirSync(root)) {
      if (/^local\.gemma-(agent|chat-experimental|coder)-/.test(entry)) {
        const full = path.join(root, entry);
        try {
          matches.push({ full, mtime: fs.statSync(full).mtimeMs });
        } catch {
          /* skip */
        }
      }
    }
  }
  matches.sort((a, b) => b.mtime - a.mtime);
  return matches[0]?.full ?? null;
}

/** Recursive copy of dir → dir, overwriting. */
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDir(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

function rmrf(p) {
  try {
    fs.rmSync(p, { recursive: true, force: true });
  } catch {
    /* fine */
  }
}

// ── Step 1: compile ────────────────────────────────────────────────────────
log('compiling TypeScript…');
const isWin = process.platform === 'win32';
const tsc = spawnSync(isWin ? 'npx.cmd' : 'npx', ['tsc', '-p', '.'], {
  cwd: SRC_ROOT,
  stdio: 'inherit',
  shell: isWin // npx.cmd needs shell on Windows
});
if (tsc.status !== 0) die(`tsc exited ${tsc.status}`);
log('compile OK');

// ── Step 2: locate installed extension ─────────────────────────────────────
const installed = findInstalledExtension();
if (!installed) {
  log('no installed extension found — source build done, nothing to sync.');
  log('If you want live deploys, install the extension once via VS Code:');
  log('  Extensions view → "…" → Install from VSIX → package this repo first via `vsce package`');
  process.exit(0);
}
log('found installed extension at', installed);

// ── Step 3: sync ───────────────────────────────────────────────────────────
const outSrc = path.join(SRC_ROOT, 'out');
const outDst = path.join(installed, 'out');
const mediaSrc = path.join(SRC_ROOT, 'media');
const mediaDst = path.join(installed, 'media');
const pkgSrc = path.join(SRC_ROOT, 'package.json');
const pkgDst = path.join(installed, 'package.json');

log('wiping installed/out and installed/media…');
rmrf(outDst);
rmrf(mediaDst);

log('copying fresh out/…');
copyDir(outSrc, outDst);

log('copying fresh media/…');
copyDir(mediaSrc, mediaDst);

log('copying package.json…');
fs.copyFileSync(pkgSrc, pkgDst);

// Drop a marker file so the user and scripts can tell when the last deploy happened.
fs.writeFileSync(
  path.join(installed, '.deploy.timestamp'),
  new Date().toISOString() + '\n'
);

log('done. Reload VS Code (Ctrl+Shift+P → "Reload Window") to activate the new build.');

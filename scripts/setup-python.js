#!/usr/bin/env node
// Create python/.venv and install pinned Python deps for Vertical C.
// Idempotent: re-running upgrades deps to the pinned versions.
//
// Requires a system Python 3.10+ on PATH. If absent, prints guidance and
// exits non-zero — the extension still works without Python (router
// gracefully degrades), so this script is not run on install. Opt-in.

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const PYTHON_DIR = path.join(REPO_ROOT, 'python');
const VENV_DIR = path.join(PYTHON_DIR, '.venv');
const REQUIREMENTS = path.join(PYTHON_DIR, 'requirements.txt');

const isWin = os.platform() === 'win32';
const PYTHON_CANDIDATES = isWin ? ['py -3', 'python', 'python3'] : ['python3', 'python'];

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: false, ...opts });
  if (r.status !== 0) {
    process.exit(r.status ?? 1);
  }
}

function detectPython() {
  for (const candidate of PYTHON_CANDIDATES) {
    const [cmd, ...args] = candidate.split(' ');
    const r = spawnSync(cmd, [...args, '--version'], { encoding: 'utf8', shell: false });
    if (r.status === 0) {
      const match = /Python (\d+)\.(\d+)/.exec(r.stdout || r.stderr || '');
      if (match) {
        const [major, minor] = [parseInt(match[1], 10), parseInt(match[2], 10)];
        if (major === 3 && minor >= 10) {
          return { cmd, args };
        }
      }
    }
  }
  return null;
}

function venvPython() {
  return isWin
    ? path.join(VENV_DIR, 'Scripts', 'python.exe')
    : path.join(VENV_DIR, 'bin', 'python');
}

function main() {
  if (!fs.existsSync(REQUIREMENTS)) {
    console.error(`missing ${REQUIREMENTS}`);
    process.exit(1);
  }

  const py = detectPython();
  if (!py) {
    console.error('Python 3.10+ not found on PATH.');
    console.error('Install from https://www.python.org/ or your OS package manager.');
    console.error('The extension works without Python — the router will just return no-match.');
    process.exit(1);
  }

  if (!fs.existsSync(VENV_DIR)) {
    console.log(`creating venv at ${VENV_DIR}`);
    run(py.cmd, [...py.args, '-m', 'venv', VENV_DIR]);
  } else {
    console.log(`venv exists at ${VENV_DIR}`);
  }

  const vpy = venvPython();
  if (!fs.existsSync(vpy)) {
    console.error(`venv python missing at ${vpy}`);
    process.exit(1);
  }

  console.log('upgrading pip');
  run(vpy, ['-m', 'pip', 'install', '--upgrade', 'pip']);

  console.log(`installing ${REQUIREMENTS}`);
  run(vpy, ['-m', 'pip', 'install', '-r', REQUIREMENTS]);

  console.log('done.');
}

main();

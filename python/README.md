# Python runtime (Vertical C)

Two things live here:

1. **Router service** — `router/server.py` runs FunctionGemma-270M via
   llama.cpp bindings and serves routing decisions to the extension host.
   Spawned and managed by `src/skills/routerBridge.ts` (week 3).
2. **Skill security auditor** — `security/auditor.py` is the blocking gate
   the curation pipeline and the third-party install flow run on every
   skill. Wraps upstream `skill-security-auditor` (vendored in week 4-5).

## First-time setup

From the repo root:

```bash
npm run setup-python
```

That creates `python/.venv` and installs the pinned deps from
`requirements.txt`. The venv is gitignored.

If you want to do it manually (debugging, alternate Python version, etc.):

```bash
python -m venv python/.venv
# Windows
python/.venv/Scripts/python.exe -m pip install -r python/requirements.txt
# macOS/Linux
python/.venv/bin/python -m pip install -r python/requirements.txt
```

## Running the router in dev

```bash
# Windows
python/.venv/Scripts/python.exe -m router.server
# macOS/Linux
python/.venv/bin/python -m router.server
```

Default port `8767`. The extension auto-spawns the subprocess on activation;
running it standalone is only for isolating router issues.

## Python version

Requires Python **3.10+**. CI pins 3.11 for reproducibility; local dev is
flexible within 3.10–3.12.

## Non-negotiables

- The extension must remain functional if this subprocess fails to start.
  `route()` falls back to `{ domain: null, skillName: null, ... }`.
  See `docs/router.md`.
- Every skill — shipped, vendored, or user-installed — must pass
  `security/auditor.py` before loading. Fail-closed.

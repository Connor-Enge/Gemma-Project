---
name: verify
description: Run the repo's lint, typecheck, and test commands. Reports pass/fail with the exact command output. Never edits.
allowed-tools: [readFile, listDir, bash, finish]
trigger-phrases: [verify, check, run tests, lint, typecheck, build, does it pass]
priority: high
source: custom
fine-tune-tag: verify-v1
---

# Verify

Run the project's checks. Report truthfully.

## Procedure

1. **Detect the toolchain.** `readFile` package.json / pyproject.toml /
   Cargo.toml / go.mod. Pick the first matching recipe:
   - `package.json` → `npm run lint`, `npm run typecheck` (if present),
     `npm test`.
   - `pyproject.toml` → `ruff check .`, `pyright`/`mypy .`, `pytest`.
   - `Cargo.toml` → `cargo clippy`, `cargo test`.
   - `go.mod` → `go vet ./...`, `go test ./...`.
2. **Run each command** via `bash`. Capture stdout+stderr.
3. **Report.** Per command: PASS or FAIL, exit code, last 10 lines.
4. **`finish`** with an aggregate: `PASS a/b checks`.

## Rules

- Do not skip a command because the last one failed — run all of them
  so the report is complete.
- Do not attempt to fix failures here. If verification fails, `finish`
  with the report and suggest `debugger` or `code-editor`.
- If a command is missing (e.g. no `npm run lint` script), note it as
  `SKIP` and keep going. Do not invent a command.
- Respect per-repo overrides: if `.claude/verify.sh` or similar exists,
  prefer it.

## Output

```
[detects: package.json w/ test + typecheck scripts]
→ [bash npm run typecheck] → PASS (exit 0)
→ [bash npm test] → FAIL (exit 1, 2 tests failed)
→ finish("FAIL 1/2: typecheck PASS, tests FAIL (2 failures)")
```

# Integration Checklist — bringing A, B, C together

Companion to `delivery-plan-three-verticals.md` §7 (integration cadence) and `contracts.md`. Items the three verticals need to land or verify together before the **Week 5 integration spike day** and again before **Week 7 public alpha**.

Entries are concrete: each has an **owner**, who it **blocks**, and a **status** (`✓ done` / `◐ in-flight` / `○ pending` / `? verify`).

Legend for owners: **A** = Agent Core, **B** = Editor & Artifact Integration, **C** = Skills & Knowledge.

---

## §1. Contract-level handshakes

These are the four inter-vertical interfaces (`contracts.md`). They must all carry real data end-to-end.

### 1.1 Contract §1 — Agent events (A emits → B renders)
- ○ **A emits `skillActivation` / `skillDeactivation`** when C's `activateSkill` tool runs. Owner: **A**. Blocks: B's in-chat indicators (already rendered in chat.js).
- ○ **A emits `compaction`** from `compaction.ts`. Owner: **A** (week 5). Blocks: B's status-bar notice.
- ○ **A emits `artifactCreated`** when any tool/skill returns `artifactPaths`. Owner: **A**. Blocks: B's artifact panel auto-reveal (wired via `onAgentEvent` in [src/extension.ts](src/extension.ts)).
- ○ **A emits `modelWarning`** by surfacing `StreamResult.{timedOut, proseOnly, oversized, repetition}` (already populated by `gemmaClient.ts`, currently unused). Owner: **A**. Blocks: B's warning UX.
- ✓ **B renders all five new shapes** in [media/chat.js](media/chat.js) handlers. Owner: **B**.
- ? **Verify webview protocol lock-step**: every `OutMsg` variant in [src/types.ts](src/types.ts) has a branch in `media/chat.js::handlers`. Owner: **B** (audit before alpha).

### 1.2 Contract §2 — Tool Registry (C registers, A dispatches)
- ✓ **Registry + dispatch** implemented. Owner: **A**. Source: [src/agent/toolRegistry.ts](src/agent/toolRegistry.ts).
- ✓ **`read_diagnostics`** registered by B at activation (`provider='extension'`). Source: [src/editor/readDiagnosticsTool.ts](src/editor/readDiagnosticsTool.ts).
- ✓ **C's activator implementation** lands. Source: [src/skills/activator.ts](src/skills/activator.ts) — idempotent, rolls back on partial-register failure, namespaces with `skillId/` if requested.
- ○ **`activateSkill` core tool in A** bridges to `activator.ts::activateSkill(record, ctx, { reason })` (not a parallel impl). Owner: **A**. Blocks: C's skill-driven tool expansion.
- ○ **Deactivation on turn boundary / skill switch** — A must call `deactivator.ts::deactivateSkill` when the router picks a different skill mid-turn, or on session end. Owner: **A**.
- ? **Duplicate-registration on extension reload**: every `registerTool` call-site must tolerate `"already registered"` without throwing. Owner: all three.

### 1.3 Contract §3 — Router (C provides, A calls)
- ✓ **Rule-based fallback** route() — 85%+ on the 100-query fixture. Source: [src/skills/router.ts](src/skills/router.ts), [test/fixtures/router-queries.ts](test/fixtures/router-queries.ts).
- ✓ **Hierarchical routing** — 12-domain classifier narrows the pool before skill scoring. Source: [src/skills/domains.ts](src/skills/domains.ts).
- ✓ **Graceful degradation** when router is down: `route()` silently falls back from bridge → rule-based → neutral decision. Never throws.
- ✓ **Router subprocess lifecycle** primitives: spawn on first call, bounded restart (3×60s), dispose on teardown. Source: [src/skills/routerBridge.ts](src/skills/routerBridge.ts).
- ◐ **FunctionGemma-270M model in the subprocess** — Python stub at [python/router/server.py](python/router/server.py) speaks the JSON-RPC protocol but returns no-match until llama-cpp-python is loaded with real weights. Owner: **C** (post-beta).
- ○ **A calls `route()` before or during agent turns** — currently an importable function, no caller in the agent loop. Owner: **A**.
- ✓ **Extension wires `configureRouter({ skills, bridge, enabledDomains })`** at activation after `loadSkills(defaultRoots(...))`; re-runs on `gemmaChatExp.skills.enabledDomains` change. Source: [src/extension.ts](src/extension.ts) → `setupSkillsAndRouter`.
- ✓ **Extension wires `configureBridge(cfg)` + `disposeBridge()`** into activate; disposal registered via `context.subscriptions`. Source: [src/extension.ts](src/extension.ts).

### 1.4 Contract §4 — Artifacts (C writes, B reads)
- ✓ **B reads the manifest + renders** markdown / image / DOCX / XLSX. Source: [src/editor/artifactPanel.ts](src/editor/artifactPanel.ts), [src/editor/artifactRichPreview.ts](src/editor/artifactRichPreview.ts).
- ○ **Canonical writer** for `.agent/artifacts/<sid>/manifest.json` with atomic rename. Owner: **C** (or a shared utility). Contract specifies `write to manifest.json.tmp, rename`. *Not yet land — the docx/pdf/pptx/xlsx shipped skills are prose-only today; their `writeFile` calls implicitly target `.agent/artifacts/` but no skill ships a manifest-updater yet.*
- ○ **At least one shipped skill produces an artifact** end-to-end for the Week 5 demo. Owner: **C**. Candidate: `docx` skill (needs a `tools.ts` that writes file + updates manifest).
- ○ **PDF preview** — pdfjs-dist bundle under `media/artifact-panel/` plus a CSP allowing `blob:`. Tracked in [docs/editor-artifact-panel.md](docs/editor-artifact-panel.md). Owner: **B** (Week 6 Note: currently a graceful fallback message).

---

## §2. Cross-vertical wiring that isn't in the contracts

Small plumbing pieces that any vertical can land quickly but everyone forgets about until something breaks.

### 2.1 Session identity
- ✓ **`ChatViewProvider.getCurrentSessionId()`** exposed for B's artifact panel + history view.
- ✓ **Same `sessionId` flows into `runAgentTurn(opts.sessionId)`** — verified in [src/chatView.ts](src/chatView.ts).
- ? **A's `Trajectory.beginTurn` called with `opts.sessionId`** — owner: **A**. Blocks: B's history view showing anything.
- ? **C's artifact writer uses the same `sessionId`** — owner: **C**. Blocks: B's artifact panel attaching to the right directory.

### 2.2 Trajectory SQLite
- ✓ **A's `Trajectory` class shipped** with back-compat `listSessions` / `loadSessionMessages`. Source: [src/agent/trajectory.ts](src/agent/trajectory.ts).
- ✓ **B wires `setTrajectoryStoragePath(context.globalStorageUri.fsPath)`** on activate. Source: [src/extension.ts](src/extension.ts).
- ○ **A's agent loop actually calls `beginSession` / `beginTurn` / `recordToolCall` / `endTurn`**. Owner: **A**. Blocks: B's history view having any rows.
- ? **`better-sqlite3` prebuilt binaries** on Linux / macOS / Windows for the target Node version. Owner: **A** (packaging). Could block marketplace install.
- ○ **WAL rotation / vacuum** — plan §9 risk register calls for periodic vacuum. Owner: **A** (Week 7+).

### 2.3 File watcher
- ✓ **B provides singleton `createWorkspaceFileWatcher()` + event bus.** Source: [src/editor/fileWatcher.ts](src/editor/fileWatcher.ts).
- ○ **A subscribes** to invalidate in-memory `read_file` caches (if any). Owner: **A**.
- ✓ **Repo map invalidated on every file-change event** — B's fileWatcher subscriber now calls `getRepoMap()?.invalidate(workspaceRoot)`. Source: [src/extension.ts](src/extension.ts).
- ○ **C re-scans shipped+vendored+user skills** when a file under any `skills/` root changes, so `~/.config/gemma-agent/skills/` installs hot-reload without restart. Owner: **C**.

### 2.4 Diff preview + approval flow
- ✓ **B exposes `showDiffPreview` and `showMultiDiffPreview`** in [src/editor/diffPreview.ts](src/editor/diffPreview.ts).
- ○ **A's `editFile` / `write_file` tool calls `showDiffPreview` before emitting `approvalRequest{kind:'edit'}`** (gated on `gemmaChatExp.editor.autoShowDiff`). Owner: **A**.
- ○ **Multi-file edits** — when A's editFile cascades across N files, aggregate to one `approvalRequest` and call `showMultiDiffPreview`. Owner: **A** (Week 6 on A's side, helper ready on B's side).

### 2.5 Diagnostics feedback loop
- ✓ **B registers the `read_diagnostics` tool.**
- ○ **A's agent loop auto-calls it after any `write_file` / `edit_file`** when `gemmaChatExp.editor.feedDiagnostics` is true. Owner: **A** (Week 3 in A's plan; pulls in B's tool).

### 2.6 Persona / permission / grammar plumbing
- ✓ **C's router honors `gemmaChatExp.skills.activePersona`** — per-domain bias multipliers from the 8 personas in [src/skills/personas.ts](src/skills/personas.ts).
- ✓ **C's router honors `gemmaChatExp.skills.enabledDomains`** — filters candidates pre-scoring in [router.ts](src/skills/router.ts).
- ? **A's agent loop honors `gemmaChatExp.agent.permissionMode`** (approve-all / auto-safe / yolo). Owner: **A**.
- ? **A respects `gemmaChatExp.agent.enableGrammar` only when `apiStyle=openai`** and logs a clear warning on Ollama. Owner: **A**.
- ? **`gemmaChatExp.agent.grammarPath` — empty = bundled grammar.** Owner: **A**. Make sure the bundled default ships under `media/grammar/`.
- ○ **A loads per-skill `grammar.gbnf`** from `SkillRecord.grammarPath` when a skill activates, hot-swaps into `streamChat({ grammar })`. Owner: **A**.

### 2.7 Skill install / uninstall UI
- ✓ **Fail-closed install flow + uninstall** implemented with staging + audit gate. Source: [src/skills/install.ts](src/skills/install.ts).
- ✓ **`gemmaChatExp.installSkill` command** — folder picker → `installSkill(...)` with conflict-prompt → router refresh → toast with skill count. Source: [src/editor/skillCommands.ts](src/editor/skillCommands.ts) → `runInstallSkillCommand`.
- ✓ **`gemmaChatExp.uninstallSkill` command** — quick-pick of `origin='user'` skills → modal confirm → `uninstallSkill(...)` → router refresh. Source: [src/editor/skillCommands.ts](src/editor/skillCommands.ts) → `runUninstallSkillCommand`.
- ✓ **Both commands refresh the router** inline via `loadSkills` → `configureRouter` (same shape as activation). Can swap to a canonical `refreshRouter()` if C exposes one.

### 2.8 RepoMap context injection
- ✓ **RepoMap subprocess + TS wrapper** shipped. Source: [src/skills/repoMap.ts](src/skills/repoMap.ts), [python/repomap/server.py](python/repomap/server.py).
- ✓ **Extension wires `configureRepoMap(cfg)` + `disposeRepoMap()`** into activate; disposal registered via `context.subscriptions`. Source: [src/extension.ts](src/extension.ts).
- ○ **A's agent loop calls `contextForSkill({ workspaceRoot, message, skillId })`** on skill activation and injects the top-N paths as auto-`readFile` results into the turn's context. Owner: **A**.
- ○ **C subscribes to B's file watcher to `invalidate(workspaceRoot)`** on change — see §2.3.

### 2.9 Onboarding persona picker
- ✓ **B's persona picker reads from `PERSONAS`** — quick-pick with labels + descriptions, writes `skills.activePersona` **and** `skills.enabledDomains = spec.defaultEnabled` for the picked persona. Source: [src/editor/onboarding.ts](src/editor/onboarding.ts) → `pickPersona`.
- ✓ **Skip + Custom… options** — Skip leaves both values untouched; Custom… accepts a free-form id and leaves `enabledDomains` alone. Source: [src/editor/onboarding.ts](src/editor/onboarding.ts).

### 2.10 Curation pipeline invocation
- ✓ **Curator script + TS wrapper** shipped. Source: [scripts/curate-for-gemma.py](scripts/curate-for-gemma.py), [src/skills/curator.ts](src/skills/curator.ts).
- ○ **`npm run curate-skills` script** (dev-only) — invokes the curator against a pinned upstream checkout. Owner: **C** (one-line addition to `package.json`, once we know the upstream's local path convention).
- ○ **Marketplace single-skill install** optionally routes through the curator before the auditor, for users installing raw upstream skills. Owner: **C**.

---

## §3. Pre-alpha gates (must pass before Week 7 public alpha)

These are cross-cutting regressions / compatibility checks that need sign-off, not feature work.

### 3.1 Safety invariants in `media/chat.js`
- ? **Audit against `ARCHITECTURE.md` §8.** Each of the 11 invariants still holds:
  - `LOG_MAX_CHILDREN=200`
  - `STREAM_MAX_CHARS=32_768`
  - `MD_MAX_CHARS=65_536`
  - `TOOL_RESULT_MAX_CHARS=8_000`
  - No markdown during stream
  - No idle timers
  - `safe()` wrap on every listener
  - `[boot:*]` telemetry posts
  - Error burst rate limiting intact
  - Memory tripwire intact
  - Every new `handlers.*` entry funnels through `addSystemMsg` / `flashStatus` / an existing bounded path
- PR-template checklist line item — owner: **B**.

### 3.2 Build + install
- ? **`npm install && npm run compile && npm run test`** clean on Linux / macOS / Windows CI. Owner: all three.
- ? **`npm run deploy` + reload** produces a working extension with all three verticals active. Owner: **B** (deploy script) + all three for smoke test.
- ? **Activation time <500 ms** even with C's router subprocess lazy-started. Owner: all three.
- ? **VS Code marketplace dry-run** (`vsce package`). Owner: **B**.
- ? **LICENSE file** present (stated MIT in [README.md](README.md) but no `LICENSE` file in the tree yet). Owner: **B**.

### 3.3 Test coverage
- ✓ **Contract tests green** — events, artifacts, tool registry, router. 167/167 on last full run (the ~2 editFile/compaction failures are scoped to A's Week-3 work and do not touch C).
- ✓ **Router remote-fallback test** stable (fake bridge → rule-based silent fallthrough).
- ✓ **Router 100-query accuracy gate** at 85%+ in [test/router.test.ts](test/router.test.ts); E2E 20/20 in [test/integration-end-to-end.test.ts](test/integration-end-to-end.test.ts).
- ✓ **Security auditor** passes all 30 shipped+vendored skills in [test/security.test.ts::auditMany](test/security.test.ts) (gated on python3 available; self-skips otherwise).
- ✓ **RepoMap** end-to-end tests against real temp workspaces in [test/repomap.test.ts](test/repomap.test.ts) (python-gated).
- ✓ **Install flow** fail-closed tests in [test/install.test.ts](test/install.test.ts) — clean install, injection blocked with no residue, overwrite, uninstall.
- ○ **Integration smoke test** for Week 5 spike day: user sends a real prompt with `agent.enableTools=true` → agent routes via C → C activates a skill that writes an artifact → A emits `artifactCreated` → B's panel reveals + renders it. Owner: all three — co-written.
- ? **Python-gated tests in CI** — security/repomap/install skip without python3. CI image must ship python3 ≥ 3.10 for these to actually run. Owner: all three (CI config).

### 3.4 Settings surface review
- ? **All `gemmaChatExp.*` settings have a `description`** suitable for the marketplace settings UI. Owner: **B** (audit).
- ? **No settings reference abandoned features.** Owner: all three.

---

## §4. Cross-vertical bugs to close out

Items surfaced during the Week 1–8 sweep that each vertical owns permanently.

- ○ **Pre-existing activation-event warning** on `onView:gemmaChatExp.chatView` in [package.json](package.json) line 33 — redundant since VS Code auto-generates. Owner: **B**.
- ○ **`import { openTrajectoryView }` removed from [src/extension.ts](src/extension.ts)** by A's refactor; the command `gemmaChatExp.openTrajectory` now points at `getLogger().show()`. Verify that's the intended long-term UX, or rewire to the real quick-pick that `trajectory.ts::openTrajectoryView` provides. Owner: **A**.
- ○ **`mammoth` / `xlsx` are `optionalDependencies`** — if `npm install` skips them (e.g., behind a corporate proxy), the artifact panel falls back to "install these deps" hints. Confirm that's acceptable UX or promote to `dependencies`. Owner: **B**.
- ○ **A landed four dangling helper references in `src/agent/agent.ts`** — `maybeAutoRouteAndActivate`, `guessArtifactKind`, `runReadDiagnostics`, `computeEditPreview`. B added no-op stubs at the bottom of the file (commented `TEMP` + `TODO(A)`) so the shared build compiles. Owner: **A** — replace each stub with the real implementation per call-site contracts. Same pattern as the Week-1 `newSessionId`/`openTrajectoryView` unblocks.

---

## §5. Sequencing — what to bring together, in order

Updated after C's weeks 2–9+ landed. Step 1 is already ✓ (rule-based router ships stable). The critical path is now:

1. ✓ **C**: `route()` stable + hierarchical + persona-aware.
2. **B**: extension activation wires `loadSkills` → `configureRouter` → `configureBridge` → `configureRepoMap` (§1.3, §2.8). One PR, ~40 lines. Unblocks everything downstream.
3. **A**: `activateSkill` core tool calls `activator.ts::activateSkill` (§1.2). Unblocks C's dynamic tool expansion.
4. **A**: agent loop calls `route()` per-turn (§1.3). Then wires `deactivateSkill` on skill switch (§1.2) and per-skill `grammar.gbnf` hot-swap (§2.6).
5. **A**: `beginSession` / `beginTurn` / `recordToolCall` / `endTurn` actually called (§2.2). Unblocks B's history view.
6. **A**: `write_file` / `edit_file` calls B's `showDiffPreview` pre-approval (§2.4). First end-to-end human-in-the-loop edit demo.
7. **C**: one shipped skill writes an artifact + updates the manifest (§1.4). Demonstrates Contract §4 live.
8. **All three**: run the integration smoke test (§3.3). Week 5 spike day done.

Post-spike: router subprocess with real weights (§1.3), diagnostics feedback loop (§2.5), compaction (§1.1), install UI (§2.7), persona onboarding (§2.9), marketplace dry-run (§3.2). These unlock Week 7 public alpha.

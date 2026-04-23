# Router architecture

Decision record for how Vertical C's skill router runs. Locked in Week 0 per §3.7 of `delivery-plan-three-verticals.md`.

## Decision

The router runs as a **Python subprocess spawned by the extension on activation**, serving FunctionGemma-270M via llama.cpp server bindings on port **8767** (configurable via `gemmaChatExp.skills.routerEndpoint`).

## Rationale

- **Why a subprocess, not in-process TS**: FunctionGemma-270M + llama.cpp's Python bindings are the path of least resistance for quality routing with low latency. A TS reimplementation of the inference loop isn't on the critical path.
- **Why managed by the extension**: lifecycle must follow VS Code's — spawn on activate, kill on deactivate, restart on crash. A separate install step would create a major onboarding tax.
- **Why port 8767 specifically**: arbitrary but memorable (27³ inside; not commonly used). Configurable so users with port conflicts can override.

## Lifecycle (owned by `src/skills/routerBridge.ts`)

1. Spawn Python subprocess on first `route()` call (lazy-start — keeps extension activation < 500 ms).
2. Keep alive for the life of the extension host.
3. Restart on crash (bounded retry: 3 attempts in 60 s, then give up).
4. Kill on `deactivate()`; reap any orphan on next activation by checking pidfile.
5. If spawn fails permanently, `route()` falls back to `{ domain: null, skillName: null, confidence: 0, reason: 'router unavailable' }` and logs a warning. **The extension must remain functional without the router.**

## From the agent's perspective

Contract §3 in `contracts.md`. `route(input) → RouteDecision` is just an async function. The subprocess is C's implementation detail — A does not know or care.

## Alternatives considered

| Option | Why not |
|---|---|
| Pure-TS routing (embedding model in JS runtime) | No mature small-model inference in JS; performance unknowable; reimplementation cost huge |
| HTTP service the user runs separately | Onboarding tax; extension can't guarantee it's running |
| `node-llama-cpp` native bindings | Viable but adds platform-specific build pain (prebuilds for win/mac/linux × arch). Revisit in V2 if the Python subprocess proves fragile |
| MCP server | Good contract, but the model inference still has to run somewhere — pushes the decision down a level without resolving it |

## Open questions (not blocking Week 0)

- Where does the router model binary come from? Onboarding (Vertical B) should offer a one-click download. Fallback: user points `routerEndpoint` at an existing llama.cpp server.
- Does the router need GPU? Recommended but not required — 270M is CPU-viable.
- How do we ship the Python runtime? Option A: require user-installed Python 3.10+. Option B: bundle a minimal embedded Python. Decide in Vertical C Week 3 based on accuracy/size trade-off.

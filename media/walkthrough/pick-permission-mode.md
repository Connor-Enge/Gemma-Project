# Choose a permission mode

The agent runs tools against your workspace. Pick how it asks for approval.

| Mode           | Behaviour                                                     |
|----------------|---------------------------------------------------------------|
| `approve-all`  | Ask for approval on every tool call. **Safest default.**      |
| `auto-safe`    | Auto-approve read-only ops. Prompt for writes and shell runs. |
| `yolo`         | Never prompt. Only use with a clean git tree.                 |

You can change this at any time via `gemmaChatExp.agent.permissionMode` or
by running `Gemma Chat (experimental): Onboarding: Pick Permission Mode`.

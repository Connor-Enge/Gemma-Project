# Artifact panel — build setup

Companion to `src/editor/artifactPanel.ts`. Records the Week 1 decision Engineer B owes per `delivery-plan-three-verticals.md` §5.3.

## Why this webview is separate from `media/chat.js`

`media/chat.js` is frozen under 11 safety invariants (see `ARCHITECTURE.md` §8 and `contracts.md` "Safety-invariant inheritance"). We do not introduce a framework into that file. The artifact panel is a **second, independent webview** that renders Office/PDF artifacts where off-the-shelf React libraries pay for themselves. Nothing it does can leak back into the chat webview.

## Bundler: Vite + @vitejs/plugin-react

- **Build output**: a single JS bundle + a single CSS bundle, hashed, emitted into `media/artifact-panel/`.
- **Inlining**: both files are inlined into the webview HTML at `resolveWebviewView` time (same `asWebviewUri` trick chat.js uses — see `chatView.ts::render`), so the panel has zero runtime network reach.
- **CSP**: `default-src 'none'; style-src ${cspSource} 'unsafe-inline'; script-src ${cspSource} 'nonce-...'; img-src ${cspSource} data: blob:;` — `blob:` is needed for pdf.js page rendering via `URL.createObjectURL`.

## Dependencies (added when the Week 4 implementation lands)

| Purpose | Package |
|---|---|
| Framework | `react`, `react-dom` |
| Build | `vite`, `@vitejs/plugin-react` |
| PDF preview | `pdfjs-dist` (workers bundled per Vite's `?worker` import) |
| DOCX preview (Week 6) | `mammoth` (DOCX → semantic HTML) |
| XLSX preview (Week 6) | `xlsx` / SheetJS community build |
| Markdown | our existing tiny renderer copied from chat.js — do not pull in a second markdown lib |

No state-management library. No routing lib. The panel is a list + a preview pane; `useReducer` is more than enough.

## File layout (arrives in Week 4)

```
src/editor/
├─ artifactPanel.ts             # extension-host side (exists — Week 1 scaffold)
└─ artifactPanel/
   ├─ main.tsx                  # Vite entry
   ├─ App.tsx
   ├─ preview/{PdfPreview,DocxPreview,XlsxPreview,MarkdownPreview,ImagePreview}.tsx
   └─ vite.config.ts

media/artifact-panel/           # build output (gitignored)
└─ {bundle}.{js,css}
```

## Safety budget

The artifact panel inherits the spirit of chat.js's bounds but its own explicit ceilings — keep them near the top of `App.tsx`:

- `ARTIFACT_LIST_MAX = 200` artifacts visible; older entries collapse under a "show older" fold.
- `PREVIEW_MAX_BYTES = 5 * 1024 * 1024` — anything above renders "File too large to preview; click to open in a tab".
- `PDF_MAX_PAGES_RENDERED = 50` — paginate the rest on demand.
- PDF/DOCX/XLSX parsing runs inside a Web Worker so a malformed file can't freeze the webview.

## Non-goals for the Week 4 MVP

- Editing artifacts from the panel — read-only.
- Thumbnails or a grid view — single-column list + preview pane is enough.
- Cross-session artifact browsing — scoped to the current `sessionId` only; history view (Week 5) handles cross-session navigation.

// Vertical B — extension-host rich preview decoders for DOCX / XLSX.
// See delivery-plan-three-verticals.md §5.1 Week 6.
//
// DOCX (mammoth) and XLSX (SheetJS) are pure-Node libraries. We decode on
// the extension-host side and post the resulting HTML to the artifact panel
// webview. PDF lives in a separate path because it needs an in-webview
// renderer (pdfjs-dist); tracked in docs/editor-artifact-panel.md.
//
// Both libs are in optionalDependencies — if they aren't installed, callers
// get a null result and fall back to the generic "install these deps" note.

export interface RichPreview {
  mode: 'html' | 'text';
  body: string;
  note?: string;
}

function safeRequire<T = unknown>(name: string): T | null {
  try {
    // Use require() so failure to resolve becomes a catchable throw rather
    // than a bundler warning at extension-host load time.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require(name) as T;
  } catch {
    return null;
  }
}

const MAX_HTML_CHARS = 1_000_000; // ~1 MB of HTML is enough for a preview.

function capHtml(html: string): string {
  if (html.length <= MAX_HTML_CHARS) return html;
  return html.slice(0, MAX_HTML_CHARS) +
    `<p style="opacity:.7;font-style:italic">… [truncated at ${MAX_HTML_CHARS} chars for display — open the file from the workspace for the full document] …</p>`;
}

export async function renderDocx(buffer: Uint8Array): Promise<RichPreview | null> {
  interface MammothShape {
    convertToHtml(input: { buffer: Uint8Array }): Promise<{ value: string; messages: unknown[] }>;
  }
  const mammoth = safeRequire<MammothShape>('mammoth');
  if (!mammoth) return null;
  try {
    const { value } = await mammoth.convertToHtml({ buffer });
    return { mode: 'html', body: capHtml(value || '<p>(empty document)</p>') };
  } catch (e) {
    return { mode: 'text', body: `Failed to decode DOCX: ${(e as Error).message || e}` };
  }
}

export async function renderXlsx(buffer: Uint8Array): Promise<RichPreview | null> {
  interface XlsxShape {
    read(data: Uint8Array, opts: { type: string }): { SheetNames: string[]; Sheets: Record<string, unknown> };
    utils: { sheet_to_html(ws: unknown): string };
  }
  const xlsx = safeRequire<XlsxShape>('xlsx');
  if (!xlsx) return null;
  try {
    const wb = xlsx.read(buffer, { type: 'array' });
    const sheetNames = wb.SheetNames.slice(0, 12); // cap tabs shown
    const sections: string[] = [];
    for (const name of sheetNames) {
      const ws = wb.Sheets[name];
      const html = xlsx.utils.sheet_to_html(ws);
      sections.push(
        `<section><h3 style="margin:12px 0 4px">${escapeHtml(name)}</h3>${html}</section>`
      );
    }
    if (wb.SheetNames.length > sheetNames.length) {
      sections.push(
        `<p style="opacity:.7;font-style:italic">+ ${wb.SheetNames.length - sheetNames.length} more sheet(s) — open the file from the workspace to see them.</p>`
      );
    }
    return { mode: 'html', body: capHtml(sections.join('\n')) };
  } catch (e) {
    return { mode: 'text', body: `Failed to decode XLSX: ${(e as Error).message || e}` };
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

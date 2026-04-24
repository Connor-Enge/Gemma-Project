(function () {
  'use strict';

  // ===========================================================================
  // Gemma Coder chat webview — full rewrite for memory safety.
  //
  // Design invariants (violating any of these puts the webview back on the
  // path to crashing the VS Code window):
  //
  //   1. No array/map/object grows without a hard cap.
  //   2. Every DOM-append path has a paired prune.
  //   3. No regex runs on unbounded input.
  //   4. No scheduled callback (rAF, setTimeout) loops indefinitely.
  //   5. Error reporting itself is rate-limited so a render loop that keeps
  //      throwing cannot cascade into memory exhaustion via its own banners.
  //   6. A memory-pressure tripwire nukes runtime state if the JS heap
  //      approaches its limit — the renderer crash that would otherwise
  //      take the whole VS Code window down is preempted here instead.
  //
  // Features intentionally dropped from the previous implementation: the
  // planner tab, rich per-tool renderers (git-diff colouring, diagnostics,
  // outlines, etc.), sub-agent nested threads, running-toast, inline
  // mini-diffs, URL cards, and the phase <details> grouping. The backend
  // may still emit events for those — they are silently ignored.
  // ===========================================================================

  // ---- Boot-time debug hooks -------------------------------------------------
  // Every stage of initialization logs to console so we can see where the
  // webview dies if it does. The extension host also receives these via
  // postMessage so they show up in its Output channel — this is the only
  // reliable way to debug a webview that crashes before any UI appears.
  const BOOT_STAGES = [];
  function bootLog(stage, detail) {
    const entry = { t: Date.now(), stage: String(stage), detail: detail == null ? null : String(detail).slice(0, 400) };
    BOOT_STAGES.push(entry);
    if (BOOT_STAGES.length > 50) BOOT_STAGES.shift();
    try { console.log('[gemma-chat boot]', entry.stage, entry.detail || ''); } catch (_) {}
    try {
      if (typeof vscode !== 'undefined' && vscode && vscode.postMessage) {
        vscode.postMessage({ type: 'webviewDebug', stage: entry.stage, detail: entry.detail, t: entry.t });
      }
    } catch (_) {}
  }
  bootLog('iife-entered');

  let vscode;
  try {
    vscode = acquireVsCodeApi();
    bootLog('vscode-api-acquired');
  } catch (err) {
    bootLog('vscode-api-FAILED', err && err.message);
    try { console.error('[gemma-chat] acquireVsCodeApi threw:', err); } catch (_) {}
    // Without a vscode bridge the webview is useless, but at least show the user.
    if (document.body) {
      document.body.insertAdjacentHTML('afterbegin',
        '<div style="color:#f55;padding:8px;font-family:monospace">acquireVsCodeApi() failed: ' +
        String(err && err.message || err).replace(/[<>&]/g, '') + '</div>');
    }
    return;
  }

  // ---- Hard limits -----------------------------------------------------------
  const LOG_MAX_CHILDREN = 200;
  const LOG_KEEP_CHILDREN = 160;
  const STREAM_MAX_CHARS = 32_768;
  const MD_MAX_CHARS = 65_536;
  const TOOL_RESULT_MAX_CHARS = 8_000;
  const SHELL_LIVE_MAX_CHARS = 24_000;
  const PROGRESS_MAX_CHARS = 400;
  const REPLAY_MAX_MESSAGES = 150;
  const TODOS_MAX = 30;
  const MENTION_MAX_ITEMS = 10;
  const ERROR_BURST_WINDOW_MS = 1_000;
  const ERROR_BURST_LIMIT = 3;
  const ERROR_BANNER_MIN_INTERVAL_MS = 2_000;
  const STATUS_HIDE_DEFAULT_MS = 5_000;
  const MEMORY_TRIP_RATIO = 0.80;
  const MEMORY_TRIP_INTERVAL_MS = 5_000;

  // ---- Error boundary --------------------------------------------------------
  // The boundary is installed BEFORE any other code, so initialization
  // errors surface. `report()` tolerates the `els` object not yet being
  // built (an early boot error would otherwise recurse when addSystemMsg
  // accessed `els.log`).
  let errorBurstStart = 0;
  let errorBurstCount = 0;
  let lastErrorBannerAt = 0;
  function report(label, detail) {
    try { console.error('[gemma-chat]' + label, detail); } catch (_) {}
    // Mirror to the extension host immediately — this is what surfaces
    // crashes that happen before the UI renders anything.
    try {
      if (vscode && vscode.postMessage) {
        vscode.postMessage({
          type: 'webviewError',
          label: String(label || ''),
          message: String((detail && (detail.message || (typeof detail === 'string' ? detail : null))) || 'error').slice(0, 400),
          stack: (detail && detail.stack) ? String(detail.stack).slice(0, 2000) : undefined
        });
      }
    } catch (_) {}
    const now = Date.now();
    if (now - errorBurstStart > ERROR_BURST_WINDOW_MS) {
      errorBurstStart = now;
      errorBurstCount = 0;
    }
    errorBurstCount++;
    if (errorBurstCount > ERROR_BURST_LIMIT) return;
    if (now - lastErrorBannerAt < ERROR_BANNER_MIN_INTERVAL_MS) return;
    lastErrorBannerAt = now;
    const msg = (detail && (detail.message || (typeof detail === 'string' ? detail : null))) || 'error';
    // Guard every DOM reach — during early boot `els` may still be in TDZ
    // or `els.log` may not exist yet. Silent swallow is correct: the error
    // has already been console.error'd and posted to the host.
    try {
      if (typeof els !== 'undefined' && els && els.log) {
        addSystemMsg('error', 'UI error: ' + String(msg).slice(0, 200));
      }
    } catch (_) { /* last resort — give up on in-page banner */ }
  }
  function safe(fn, label) {
    try { return fn(); } catch (err) { report(label || 'safe', err); }
  }
  window.addEventListener('error', (ev) => {
    report('window.onerror', ev.error || ev.message);
    ev.preventDefault();
  });
  window.addEventListener('unhandledrejection', (ev) => {
    report('rejection', ev.reason);
    ev.preventDefault();
  });
  bootLog('error-boundary-installed');

  // ---- DOM references --------------------------------------------------------
  const q = (id) => document.getElementById(id);
  const els = {
    log:           q('log'),
    input:         q('input'),
    sendBtn:       q('sendBtn'),
    stopBtn:       q('stopBtn'),
    newBtn:        q('newBtn'),
    sessionBtn:    q('sessionBtn'),
    sessionLabel:  q('sessionLabel'),
    settingsBtn:   q('settingsBtn'),
    modelBtn:      q('modelBtn'),
    modelLabel:    q('modelLabel'),
    approvalBtn:   q('approvalBtn'),
    approvalLabel: q('approvalLabel'),
    statusBar:     q('statusBar'),
    statusText:    q('statusText'),
    statusCancel:  q('statusCancel'),
    tokenLabel:    q('tokenLabel'),
    tokenFill:     q('tokenFill'),
    todoPanel:     q('todoPanel'),
    mentionMenu:   q('mentionMenu')
  };
  bootLog('dom-refs-collected', 'log=' + !!els.log + ' input=' + !!els.input + ' sendBtn=' + !!els.sendBtn);
  // Mirror full element presence report to the host for diagnostics.
  try {
    const presence = {};
    for (const k of Object.keys(els)) presence[k] = !!els[k];
    vscode.postMessage({ type: 'webviewDebug', stage: 'dom-presence', detail: JSON.stringify(presence), t: Date.now() });
  } catch (_) {}
  if (!els.log || !els.input || !els.sendBtn) {
    const missing = Object.keys(els).filter(k => !els[k]).join(', ');
    bootLog('critical-elements-MISSING', missing);
    if (document.body) {
      const warn = document.createElement('div');
      warn.style.cssText = 'color:#f55;padding:8px;font-family:monospace;white-space:pre-wrap';
      warn.textContent = 'Chat webview template is missing critical elements.\nMissing: ' + missing;
      document.body.insertBefore(warn, document.body.firstChild);
    }
    return;
  }

  // ---- Utilities -------------------------------------------------------------
  function toStr(x) { return typeof x === 'string' ? x : String(x == null ? '' : x); }

  function escapeHtml(s) {
    return toStr(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function short(s, n) {
    const str = toStr(s);
    const max = n || 60;
    return str.length > max ? str.slice(0, max - 1) + '…' : str;
  }

  function elt(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = toStr(text);
    return e;
  }

  // ---- Tiny markdown ---------------------------------------------------------
  // Only escapes HTML, renders fenced code blocks, inline `code`, **bold**,
  // and treats blank lines as paragraph breaks. Input is length-capped to
  // prevent pathological regex backtracking. Everything else is plain text
  // with single newlines preserved as <br>. Links / headings / blockquotes /
  // lists render as plain text — intentional; the dependency on markdown.js
  // is gone and this keeps the parser trivially cheap.
  function renderMarkdown(raw) {
    const full = toStr(raw);
    const src = full.length > MD_MAX_CHARS
      ? full.slice(0, MD_MAX_CHARS) + '\n\n… [truncated for display] …'
      : full;
    const fence = /```([A-Za-z0-9_+\-.]*)\n([\s\S]*?)```/g;
    const parts = [];
    let last = 0, m;
    while ((m = fence.exec(src)) !== null) {
      if (m.index > last) parts.push({ type: 'p', text: src.slice(last, m.index) });
      parts.push({ type: 'code', lang: m[1] || '', body: m[2] });
      last = m.index + m[0].length;
    }
    if (last < src.length) parts.push({ type: 'p', text: src.slice(last) });

    const out = [];
    for (const part of parts) {
      if (part.type === 'code') {
        out.push(
          '<div class="code-block">' +
            '<div class="code-head">' +
              '<span class="code-lang">' + escapeHtml(part.lang || 'code') + '</span>' +
              '<button type="button" class="copy-btn" data-copy>Copy</button>' +
            '</div>' +
            '<pre><code>' + escapeHtml(part.body) + '</code></pre>' +
          '</div>'
        );
      } else if (part.text.trim()) {
        out.push(renderInline(part.text));
      }
    }
    return out.join('');
  }

  function renderInline(s) {
    let body = escapeHtml(s);
    body = body.replace(/`([^`\n]+)`/g, (_m, c) => '<code class="inline-code">' + c + '</code>');
    body = body.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    const paragraphs = body.split(/\n{2,}/);
    return paragraphs
      .filter(p => p.length)
      .map(p => '<p>' + p.replace(/\n/g, '<br>') + '</p>')
      .join('');
  }

  function wireCopyButtons(root) {
    const btns = root.querySelectorAll('button[data-copy]');
    btns.forEach(btn => {
      btn.addEventListener('click', () => safe(() => {
        const code = btn.closest('.code-block');
        const target = code && code.querySelector('code');
        if (!target || !navigator.clipboard) return;
        navigator.clipboard.writeText(target.textContent || '').then(
          () => { btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = 'Copy'; }, 1200); },
          () => { btn.textContent = 'Failed'; setTimeout(() => { btn.textContent = 'Copy'; }, 1200); }
        );
      }, 'copyBtn'));
    });
  }

  // ---- DOM management --------------------------------------------------------
  // Called after every incoming message. Hard ceiling on log children
  // protects against every append path forgetting its own local cap.
  function hardPruneLog() {
    const n = els.log.children.length;
    if (n <= LOG_MAX_CHILDREN) return;
    const drop = n - LOG_KEEP_CHILDREN;
    for (let i = 0; i < drop; i++) {
      const first = els.log.firstElementChild;
      if (!first) break;
      if (first.classList.contains('log-breadcrumb')) {
        const next = first.nextElementSibling;
        if (!next) break;
        next.remove();
      } else {
        first.remove();
      }
    }
    for (const id of Object.keys(toolCards)) {
      const card = toolCards[id];
      if (!card || !card.isConnected) delete toolCards[id];
    }
  }

  // Auto-scroll is opt-out: while the user is near the bottom we follow new
  // content; as soon as they scroll up we stop pinning them. Re-engages
  // automatically when they scroll back down. Without this, streaming tokens
  // fight the user's scroll on every animation frame.
  const NEAR_BOTTOM_PX = 48;
  let scrollRaf = 0;
  let stickToBottom = true;
  function scrollToBottom() {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = 0;
      if (!stickToBottom) return;
      safe(() => { els.log.scrollTop = els.log.scrollHeight; }, 'scroll');
    });
  }
  els.log.addEventListener('scroll', () => safe(() => {
    const dist = els.log.scrollHeight - els.log.scrollTop - els.log.clientHeight;
    stickToBottom = dist < NEAR_BOTTOM_PX;
  }, 'logScroll'), { passive: true });

  // ---- Status bar ------------------------------------------------------------
  let statusTimer = 0;
  function setStatus(text, kind) {
    if (!els.statusBar) return;
    if (statusTimer) { clearTimeout(statusTimer); statusTimer = 0; }
    els.statusBar.className = 'status-bar' + (kind ? ' ' + kind : '');
    if (els.statusText) els.statusText.textContent = toStr(text);
  }
  function hideStatus() {
    if (!els.statusBar) return;
    if (statusTimer) { clearTimeout(statusTimer); statusTimer = 0; }
    els.statusBar.className = 'status-bar hidden';
  }
  function flashStatus(text, kind) {
    setStatus(text, kind);
    statusTimer = setTimeout(() => { statusTimer = 0; hideStatus(); }, STATUS_HIDE_DEFAULT_MS);
  }

  // ---- Welcome / messages ----------------------------------------------------
  function renderWelcome() {
    els.log.innerHTML = '';
    const w = elt('div', 'welcome');
    w.appendChild(elt('h2', '', 'Ready'));
    w.appendChild(elt('p', '', 'Ask a question or describe a change.'));
    els.log.appendChild(w);
  }

  function clearWelcome() {
    const w = els.log.querySelector('.welcome');
    if (w) w.remove();
  }

  function addUserMsg(text) {
    clearWelcome();
    const wrap = elt('div', 'msg user');
    wrap.appendChild(elt('div', 'role', 'you'));
    wrap.appendChild(elt('div', 'body', toStr(text)));
    els.log.appendChild(wrap);
    scrollToBottom();
    return wrap;
  }

  function addAssistantMsg(finalText) {
    clearWelcome();
    const wrap = elt('div', 'msg assistant');
    wrap.appendChild(elt('div', 'role', 'assistant'));
    const body = elt('div', 'body');
    if (finalText != null && toStr(finalText).trim()) {
      body.innerHTML = renderMarkdown(finalText);
      wireCopyButtons(body);
    } else {
      // Streaming placeholder: a single <pre> whose textContent we overwrite
      // per animation frame. No markdown parsing during the stream.
      body.appendChild(elt('pre', 'stream-pre', ''));
    }
    wrap.appendChild(body);
    els.log.appendChild(wrap);
    scrollToBottom();
    return { wrap, body };
  }

  function addSystemMsg(kind, text) {
    clearWelcome();
    const wrap = elt('div', 'msg system ' + (kind || ''));
    wrap.appendChild(elt('div', 'body', toStr(text)));
    els.log.appendChild(wrap);
    scrollToBottom();
    return wrap;
  }

  // ---- Streaming assistant ---------------------------------------------------
  let activeAssistant = null;   // { wrap, body, pre } | null
  let streamBuffer = '';
  let streamRaf = 0;

  function startStream() {
    streamBuffer = '';
    if (streamRaf) { cancelAnimationFrame(streamRaf); streamRaf = 0; }
    const ref = addAssistantMsg(null);
    activeAssistant = {
      wrap: ref.wrap,
      body: ref.body,
      pre: ref.body.querySelector('pre.stream-pre')
    };
  }

  function streamToken(chunk) {
    if (!activeAssistant) startStream();
    streamBuffer += toStr(chunk);
    if (streamBuffer.length > STREAM_MAX_CHARS) {
      const half = STREAM_MAX_CHARS >> 1;
      streamBuffer =
        streamBuffer.slice(0, half) +
        '\n… [stream truncated; full output in session log] …\n' +
        streamBuffer.slice(-half);
    }
    if (streamRaf) return;
    streamRaf = requestAnimationFrame(() => {
      streamRaf = 0;
      if (!activeAssistant || !activeAssistant.pre || !activeAssistant.pre.isConnected) return;
      activeAssistant.pre.textContent = streamBuffer;
      scrollToBottom();
    });
  }

  function endStream(finalText) {
    if (streamRaf) { cancelAnimationFrame(streamRaf); streamRaf = 0; }
    const text = finalText != null ? toStr(finalText) : streamBuffer;
    const stripped = stripEmbeddedToolCall(text);
    if (!activeAssistant) { streamBuffer = ''; return; }
    if (!stripped.trim()) {
      activeAssistant.wrap.remove();
    } else {
      activeAssistant.body.innerHTML = renderMarkdown(stripped);
      wireCopyButtons(activeAssistant.body);
    }
    activeAssistant = null;
    streamBuffer = '';
    scrollToBottom();
  }

  function stripEmbeddedToolCall(s) {
    return toStr(s)
      .replace(/```(?:tool_call|json|xml)?\s*\n[\s\S]*?```/g, '')
      .replace(/```(?:tool_call|json|xml)\s*\n[\s\S]*$/g, '')
      // Defense-in-depth: hide any raw <tool_call ...> ... </tool_call> XML
      // from the user. The agent loop should have parsed it; if it slipped
      // through, displaying ugly XML is worse than dropping it.
      .replace(/<tool_call\b[^>]*>[\s\S]*?<\/tool_call>/gi, '')
      .replace(/<tool_call\b[^>]*>[\s\S]*$/gi, '')
      // Same for Anthropic-style function_calls envelopes.
      .replace(/<function_calls>[\s\S]*?<\/function_calls>/gi, '')
      .replace(/<function_calls>[\s\S]*$/gi, '')
      .trim();
  }

  // ---- Tool cards ------------------------------------------------------------
  // `toolCards` is the ONLY lookup table we keep for live cards. It is
  // swept after every hardPruneLog pass so entries can't outlive the DOM.
  const toolCards = {};

  const TOOL_ICONS = {
    read_file: '📖', list_dir: '📖', open_file: '📖', read_tool_output: '📖',
    glob: '🔍', grep: '🔍', workspace_symbol: '🔍',
    write_file: '✎', edit_file: '✎', multi_edit: '✎', apply_patch: '✎', replace_in_file_regex: '✎',
    run_shell: '›_', run_shell_background: '›_', get_terminal_output: '›_',
    git_diff: '⎇', git_status: '⎇', git_log: '⎇', git_commit: '⎇', git_blame: '⎇', git_show: '⎇',
    run_tests: '✓', run_task: '✓',
    todo_write: '☰', plan_mode: '☰',
    web_fetch: '🌐', web_search: '🌐', http_request: '🌐'
  };

  function toolSummaryText(name, args) {
    if (!args || typeof args !== 'object') return '';
    if (args.path)    return short(args.path, 60);
    if (args.command) return short(args.command, 70);
    if (args.pattern) return short(args.pattern, 50);
    if (args.query)   return short(args.query, 50);
    if (args.url)     return short(args.url, 70);
    return '';
  }

  function addToolCard(id, name, args) {
    clearWelcome();
    const det = document.createElement('details');
    det.className = 'tool running';
    det.dataset.toolId = id;

    const sum = document.createElement('summary');
    sum.appendChild(elt('span', 'tool-icon', TOOL_ICONS[name] || '⚙'));
    sum.appendChild(elt('span', 'tool-name', name || 'tool'));
    const summaryEl = elt('span', 'tool-summary', toolSummaryText(name, args));
    sum.appendChild(summaryEl);
    const chip = elt('span', 'chip chip-running', 'running');
    sum.appendChild(chip);
    det.appendChild(sum);

    det._chip = chip;
    det._summaryEl = summaryEl;
    els.log.appendChild(det);
    toolCards[id] = det;
    scrollToBottom();
    return det;
  }

  function setToolResult(id, name, content, isError) {
    const det = toolCards[id];
    if (!det) return;
    det.classList.remove('running');
    det.classList.add(isError ? 'error' : 'ok');
    if (det._chip) {
      det._chip.className = 'chip ' + (isError ? 'chip-error' : 'chip-ok');
      det._chip.textContent = isError ? 'error' : 'done';
    }
    const live = det.querySelector('.live');
    if (live) live.remove();

    let body = toStr(content);
    if (body.length > TOOL_RESULT_MAX_CHARS) {
      const headLen = Math.floor(TOOL_RESULT_MAX_CHARS * 0.7);
      const tailLen = Math.floor(TOOL_RESULT_MAX_CHARS * 0.2);
      const head = body.slice(0, headLen);
      const tail = body.slice(-tailLen);
      body = head +
        '\n\n… [truncated ' + (body.length - headLen - tailLen) + ' chars; full output in session log] …\n\n' +
        tail;
    }

    det.querySelectorAll('.tool-body, .tool-progress').forEach(n => n.remove());
    det.appendChild(elt('pre', 'tool-body', body));
    det.open = true;
  }

  function ensureLive(id) {
    const det = toolCards[id];
    if (!det) return null;
    let live = det.querySelector('.live');
    if (!live) {
      live = document.createElement('pre');
      live.className = 'live';
      live._buf = '';
      live._raf = 0;
      det.appendChild(live);
      det.open = true;
    }
    return live;
  }

  function appendLiveChunk(id, chunk) {
    const live = ensureLive(id);
    if (!live) return;
    let buf = (live._buf || '') + toStr(chunk);
    if (buf.length > SHELL_LIVE_MAX_CHARS) {
      buf = '… [earlier output trimmed] …\n' + buf.slice(-Math.floor(SHELL_LIVE_MAX_CHARS * 0.75));
    }
    live._buf = buf;
    if (live._raf) return;
    live._raf = requestAnimationFrame(() => {
      live._raf = 0;
      if (!live.isConnected) return;
      live.textContent = live._buf;
      live.scrollTop = live.scrollHeight;
    });
  }

  function setToolProgress(id, text) {
    const det = toolCards[id];
    if (!det) return;
    let prog = det.querySelector('.tool-progress');
    if (!prog) {
      prog = elt('div', 'tool-progress');
      det.appendChild(prog);
    }
    prog.textContent = short(toStr(text), PROGRESS_MAX_CHARS);
    det.open = true;
  }

  // ---- Approvals -------------------------------------------------------------
  let pendingApproval = null;
  function addApproval(id, kind, summary, detail) {
    clearWelcome();
    const wrap = elt('div', 'approval approval-' + toStr(kind || 'other').toLowerCase());
    wrap.appendChild(elt('div', 'kind', toStr(kind).toUpperCase()));
    wrap.appendChild(elt('div', 'summary', toStr(summary)));
    if (detail) {
      const pre = elt('pre', 'detail');
      pre.textContent = toStr(detail).slice(0, 4000);
      wrap.appendChild(pre);
    }
    const row = elt('div', 'row');
    const yes = elt('button', 'primary', 'Approve');
    const no  = elt('button', '', 'Deny');
    const hint = elt('span', 'hint', 'Y: approve · N: deny');
    row.appendChild(yes);
    row.appendChild(no);
    row.appendChild(hint);
    wrap.appendChild(row);
    els.log.appendChild(wrap);
    scrollToBottom();

    const finish = (approved) => {
      if (yes.disabled) return;
      yes.disabled = true;
      no.disabled = true;
      const tag = elt('span', 'tag ' + (approved ? 'ok' : 'err'), approved ? ' → approved' : ' → denied');
      row.appendChild(tag);
      vscode.postMessage({ type: 'approvalResponse', id, approved });
      if (pendingApproval && pendingApproval.id === id) pendingApproval = null;
    };
    yes.addEventListener('click', () => safe(() => finish(true), 'approveYes'));
    no.addEventListener('click', () => safe(() => finish(false), 'approveNo'));
    pendingApproval = { id, yes, no, finish };
  }

  document.addEventListener('keydown', (ev) => safe(() => {
    if (!pendingApproval || pendingApproval.yes.disabled) return;
    const t = ev.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const k = (ev.key || '').toLowerCase();
    if (k === 'y' || k === 'enter') { ev.preventDefault(); pendingApproval.finish(true); }
    else if (k === 'n' || k === 'escape') { ev.preventDefault(); pendingApproval.finish(false); }
  }, 'approvalKeydown'));

  // ---- Todos panel -----------------------------------------------------------
  function setTodos(todos) {
    if (!els.todoPanel) return;
    const list = Array.isArray(todos) ? todos : [];
    els.todoPanel.innerHTML = '';
    if (!list.length) {
      els.todoPanel.classList.add('hidden');
      return;
    }
    els.todoPanel.classList.remove('hidden');
    const cap = Math.min(list.length, TODOS_MAX);
    for (let i = 0; i < cap; i++) {
      const t = list[i];
      if (!t) continue;
      const row = elt('div', 'todo ' + (t.status || 'pending'));
      const marker =
        t.status === 'completed'   ? '✓' :
        t.status === 'in_progress' ? '◐' : '○';
      row.appendChild(elt('span', 'marker', marker));
      row.appendChild(elt('span', 'content', toStr(t.content)));
      els.todoPanel.appendChild(row);
    }
  }

  // ---- Token bar -------------------------------------------------------------
  let contextWindow = 16384;
  function setTokens(used, cap) {
    if (cap) contextWindow = cap;
    const u = Math.max(0, +used || 0);
    const pct = Math.min(100, Math.round((u / contextWindow) * 100));
    if (els.tokenFill) {
      els.tokenFill.style.width = pct + '%';
      els.tokenFill.className = 'fill' + (pct > 85 ? ' full' : pct > 65 ? ' warn' : '');
    }
    const fmt = (n) => n >= 1000 ? (Math.round(n / 100) / 10) + 'k' : String(n);
    if (els.tokenLabel) els.tokenLabel.textContent = fmt(u) + ' / ' + fmt(contextWindow);
  }

  // ---- Mention menu / slash commands ----------------------------------------
  let slashCommands = [];
  let pendingMention = null; // { kind: 'at'|'slash', at?, id?, items, selected }

  function hideMentionMenu() {
    if (!els.mentionMenu) return;
    els.mentionMenu.classList.add('hidden');
    els.mentionMenu.innerHTML = '';
    pendingMention = null;
  }

  function showMentionItems(items, isSlash, mentionAt, queryId) {
    if (!els.mentionMenu) return;
    els.mentionMenu.innerHTML = '';
    if (!items || !items.length) { hideMentionMenu(); return; }
    const cap = Math.min(items.length, MENTION_MAX_ITEMS);
    const capped = items.slice(0, cap);
    pendingMention = {
      kind: isSlash ? 'slash' : 'at',
      at: mentionAt,
      id: queryId,
      items: capped,
      selected: 0
    };
    capped.forEach((it, i) => {
      const row = elt('div', 'mention-item' + (i === 0 ? ' selected' : ''));
      if (isSlash) {
        row.appendChild(elt('span', 'mark', '/'));
        row.appendChild(elt('span', 'name', toStr(it.name).replace(/^\//, '')));
        row.appendChild(elt('span', 'muted', toStr(it.help)));
      } else {
        const s = toStr(it);
        const base = s.split('/').pop() || s;
        row.appendChild(elt('span', 'mark', '@'));
        row.appendChild(elt('span', 'name', base));
        row.appendChild(elt('span', 'muted', s));
      }
      row.addEventListener('mousedown', (e) => safe(() => {
        e.preventDefault();
        pendingMention.selected = i;
        acceptMention();
      }, 'mentionPick'));
      els.mentionMenu.appendChild(row);
    });
    els.mentionMenu.classList.remove('hidden');
  }

  function moveMention(delta) {
    if (!pendingMention || !pendingMention.items) return;
    const n = pendingMention.items.length;
    pendingMention.selected = (pendingMention.selected + delta + n) % n;
    const rows = els.mentionMenu.querySelectorAll('.mention-item');
    rows.forEach((r, i) => r.classList.toggle('selected', i === pendingMention.selected));
  }

  function acceptMention() {
    if (!pendingMention || !pendingMention.items.length) return;
    const it = pendingMention.items[pendingMention.selected];
    if (!it) return;
    const v = els.input.value;
    if (pendingMention.kind === 'slash') {
      els.input.value = toStr(it.name) + ' ';
    } else {
      const at = pendingMention.at || 0;
      const pos = els.input.selectionStart;
      const before = v.slice(0, at);
      const after = v.slice(pos);
      const inserted = '@' + toStr(it) + ' ';
      els.input.value = before + inserted + after;
      const newPos = (before + inserted).length;
      els.input.setSelectionRange(newPos, newPos);
    }
    hideMentionMenu();
    autosizeInput();
  }

  function onInput() {
    const v = els.input.value;
    const pos = els.input.selectionStart;
    const before = v.slice(0, pos);

    // @mention only at a word boundary.
    const at = before.lastIndexOf('@');
    if (at >= 0) {
      const prev = at === 0 ? '' : before[at - 1];
      if (at === 0 || /[\s([{<,;]/.test(prev)) {
        const frag = before.slice(at + 1);
        if (!/\s/.test(frag) && frag.length <= 60) {
          const id = 'q_' + Date.now();
          pendingMention = { kind: 'at', at, id, items: [], selected: 0 };
          vscode.postMessage({ type: 'mentionQuery', query: frag, id });
          return;
        }
      }
    }

    // /slash command at start of input with no spaces yet.
    if (v.startsWith('/') && !v.includes(' ')) {
      const matches = slashCommands.filter(c => toStr(c.name).startsWith(v)).slice(0, MENTION_MAX_ITEMS);
      showMentionItems(matches, true);
      return;
    }

    hideMentionMenu();
  }

  // ---- Send / composer -------------------------------------------------------
  function send() {
    const text = els.input.value.trim();
    if (!text) return;
    els.input.value = '';
    autosizeInput();
    hideMentionMenu();
    setStatus('Thinking…');
    stickToBottom = true;
    vscode.postMessage({ type: 'send', text });
  }
  function autosizeInput() {
    els.input.style.height = 'auto';
    els.input.style.height = Math.min(els.input.scrollHeight, 240) + 'px';
  }

  // ---- Memory emergency trap -------------------------------------------------
  // `performance.memory` is a Chromium-only API; on builds where it isn't
  // exposed this function is a silent no-op and we rely on hardPruneLog.
  // When the heap is near its limit we drop essentially everything we can
  // reach so that Chromium doesn't kill the renderer (which on some host
  // configurations drags the VS Code window down with it).
  let lastTripAt = 0;
  function tripMemoryEmergency() {
    const perf = typeof performance !== 'undefined' ? performance : null;
    const mem = perf && perf.memory;
    if (!mem || !mem.jsHeapSizeLimit) return;
    const now = Date.now();
    if (now - lastTripAt < MEMORY_TRIP_INTERVAL_MS) return;
    if (mem.usedJSHeapSize / mem.jsHeapSizeLimit < MEMORY_TRIP_RATIO) return;
    lastTripAt = now;
    try { console.warn('chat: memory trip', mem.usedJSHeapSize, '/', mem.jsHeapSizeLimit); } catch (_) {}
    try {
      while (els.log.children.length > 30) els.log.firstElementChild.remove();
      for (const k of Object.keys(toolCards)) delete toolCards[k];
      streamBuffer = '';
      activeAssistant = null;
      if (streamRaf) { cancelAnimationFrame(streamRaf); streamRaf = 0; }
      if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = 0; }
    } catch (_) {}
  }

  // ---- Session replay --------------------------------------------------------
  function stripContextBlock(s) {
    return toStr(s).replace(/<editor_context>[\s\S]*?<\/editor_context>\s*/g, '').trim();
  }

  function replayMessages(messages) {
    els.log.innerHTML = '';
    stickToBottom = true;
    if (!Array.isArray(messages) || messages.length === 0) {
      renderWelcome();
      return;
    }
    const view = messages.length > REPLAY_MAX_MESSAGES
      ? messages.slice(-REPLAY_MAX_MESSAGES)
      : messages;
    if (messages.length > view.length) {
      const crumb = elt('div', 'log-breadcrumb',
        'Showing the last ' + view.length + ' of ' + messages.length + ' messages.');
      els.log.appendChild(crumb);
    }
    for (const msg of view) {
      try {
        if (!msg || typeof msg !== 'object') continue;
        if (msg.role === 'user') {
          addUserMsg(stripContextBlock(msg.content));
        } else if (msg.role === 'assistant') {
          const stripped = stripEmbeddedToolCall(msg.content);
          if (stripped.trim()) addAssistantMsg(stripped);
        } else if (msg.role === 'tool') {
          const raw = toStr(msg.content);
          const prefix = raw.match(/^tool_result\([^)]+\):\n?/);
          const body = prefix ? raw.slice(prefix[0].length) : raw;
          const tempId = 'replay_' + Math.random().toString(36).slice(2);
          const det = addToolCard(tempId, msg.toolName || 'tool', {});
          setToolResult(tempId, msg.toolName || 'tool', body, /^Error:/m.test(body));
          det.open = false;
          // Replay-only cards don't need to be addressable afterwards.
          delete toolCards[tempId];
        }
      } catch (err) { report('replay', err); }
    }
    scrollToBottom();
  }

  // ---- Message dispatch ------------------------------------------------------
  const handlers = {
    state(m) {
      slashCommands = Array.isArray(m.slashCommands) ? m.slashCommands : [];
      if (m.config) {
        contextWindow = m.config.contextWindow || contextWindow;
        if (els.modelLabel)    els.modelLabel.textContent    = m.config.model || '—';
        if (els.approvalLabel) els.approvalLabel.textContent = m.config.approvalMode || '—';
      }
      if (m.session) {
        if (els.sessionLabel) els.sessionLabel.textContent = m.session.title || 'New chat';
        setTodos(m.session.todos || []);
        setTokens(m.session.estimatedContextTokens || 0, contextWindow);
      }
      if (m.messages) {
        // A fresh messages list = session switch / reload / compaction.
        // Drop every runtime reference from the previous session so its
        // detached DOM can be garbage-collected.
        for (const k of Object.keys(toolCards)) delete toolCards[k];
        streamBuffer = '';
        activeAssistant = null;
        if (streamRaf) { cancelAnimationFrame(streamRaf); streamRaf = 0; }
        hideStatus();
        replayMessages(m.messages);
      }
    },

    prefill(m) {
      const addition = toStr(m.text);
      els.input.value = (els.input.value ? els.input.value + '\n' : '') + addition;
      els.input.focus();
      autosizeInput();
    },

    userMessage(m) {
      addUserMsg(toStr(m.text));
    },

    assistantStart() {
      startStream();
      setStatus('Typing…');
    },
    assistantToken(m) {
      streamToken(m.text);
    },
    assistantEnd(m) {
      endStream(m.text);
      setStatus('Thinking…');
    },

    toolCall(m) {
      addToolCard(m.id, m.name, m.args);
      setStatus('Using ' + toStr(m.name || 'tool') + '…');
    },
    toolEvent(m) {
      if (m.kind === 'stdout' || m.kind === 'stderr') {
        appendLiveChunk(m.callId, m.chunk);
        return;
      }
      if (m.kind === 'progress') {
        setToolProgress(m.callId, m.text);
        return;
      }
      // plan / diff / subagent_log / anything else: silently ignored.
    },
    toolResult(m) {
      setToolResult(m.id, m.name, m.content, !!m.isError);
      setStatus('Thinking…');
    },

    approvalRequest(m) {
      addApproval(m.id, m.kind, m.summary, m.detail);
    },

    todos(m) {
      setTodos(m.todos || []);
    },

    error(m) {
      addSystemMsg('error', toStr(m.text));
      flashStatus(short(m.text, 120), 'error');
    },
    systemNote(m) { addSystemMsg(m.kind || 'system', toStr(m.text)); },
    routeNote(m)  { addSystemMsg('route', toStr(m.text)); },
    statusOverride(m) { setStatus(toStr(m.text)); },

    phaseStart(m) {
      addSystemMsg('phase',
        'Phase ' + toStr(m.index || '?') + '/' + toStr(m.total || '?') + ': ' + toStr(m.name));
    },
    phaseEnd() { /* intentional no-op; start already announced it */ },
    urlReady(m) { addSystemMsg('info', 'App running at ' + toStr(m.url)); },

    // ---- Agent-build additions (Week 2) --------------------------------------
    // Each handler funnels through addSystemMsg to keep LOG_MAX_CHILDREN in force
    // and avoid introducing new DOM structures per chat.js invariants.
    skillActivation(m) {
      addSystemMsg('skill-on',
        'Skill activated: ' + toStr(m.name) +
        (m.source ? ' · source=' + toStr(m.source) : '') +
        (m.reason ? ' · ' + toStr(m.reason) : ''));
    },
    skillDeactivation(m) {
      addSystemMsg('skill-off', 'Skill deactivated: ' + toStr(m.name));
    },
    compaction(m) {
      var n = Number(m.tokensReclaimed || 0) | 0;
      addSystemMsg('compaction',
        'Context compacted (' + toStr(m.strategy || 'default') + '): reclaimed ' + n + ' tokens');
    },
    artifactCreated(m) {
      addSystemMsg('artifact',
        'Artifact: ' + toStr(m.path) + (m.kind ? ' (' + toStr(m.kind) + ')' : ''));
    },
    modelWarning(m) {
      addSystemMsg('warn', '⚠ ' + toStr(m.kind || 'warning') + ': ' + toStr(m.text));
    },

    mentionResults(m) {
      if (!pendingMention || pendingMention.kind !== 'at') return;
      if (!pendingMention.id || pendingMention.id !== m.id) return;
      const items = Array.isArray(m.files) ? m.files : [];
      showMentionItems(items, false, pendingMention.at, pendingMention.id);
    },

    done() { hideStatus(); }
  };

  function handleMessage(m) {
    const h = handlers[m.type];
    if (typeof h === 'function') h(m);
  }

  // ---- Wiring ----------------------------------------------------------------
  function wire(el, event, handler, label) {
    if (!el) { report('wire/missing', label || event); return; }
    el.addEventListener(event, (ev) => safe(() => handler(ev), 'listener:' + (label || event)));
  }

  wire(els.sendBtn,      'click', send,                                                   'sendBtn');
  wire(els.stopBtn,      'click', () => vscode.postMessage({ type: 'cancel' }),           'stopBtn');
  wire(els.newBtn,       'click', () => vscode.postMessage({ type: 'newSession' }),       'newBtn');
  wire(els.sessionBtn,   'click', () => vscode.postMessage({ type: 'pickSession' }),      'sessionBtn');
  wire(els.settingsBtn,  'click', () => vscode.postMessage({ type: 'openSettings' }),     'settingsBtn');
  wire(els.modelBtn,     'click', () => vscode.postMessage({ type: 'pickModel' }),        'modelBtn');
  wire(els.approvalBtn,  'click', () => vscode.postMessage({ type: 'toggleApproval' }),   'approvalBtn');
  wire(els.statusCancel, 'click', () => { setStatus('Stopping…'); vscode.postMessage({ type: 'cancel' }); }, 'statusCancel');

  wire(els.input, 'keydown', (e) => {
    if (pendingMention && pendingMention.items && pendingMention.items.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveMention(1); return; }
      if (e.key === 'ArrowUp')   { e.preventDefault(); moveMention(-1); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); acceptMention(); return; }
      if (e.key === 'Escape')    { hideMentionMenu(); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  }, 'inputKeydown');

  wire(els.input, 'input', () => { autosizeInput(); onInput(); }, 'inputInput');

  // Delegated click handler for any <a class="file-link" data-path=…> a
  // tool result might contain. Cheap because the listener lives on #log,
  // not on every link.
  els.log.addEventListener('click', (ev) => safe(() => {
    const a = ev.target && ev.target.closest && ev.target.closest('a.file-link');
    if (!a) return;
    ev.preventDefault();
    const path = a.dataset.path;
    if (!path) return;
    const line = a.dataset.line ? parseInt(a.dataset.line, 10) : undefined;
    vscode.postMessage({ type: 'openFile', path, line });
  }, 'logClick'));

  // Main message receiver. Every handler runs inside try/catch; hardPruneLog
  // + tripMemoryEmergency fire after every dispatch so nothing can drift
  // past the ceilings.
  window.addEventListener('message', (ev) => {
    try {
      const data = ev && ev.data;
      if (!data || typeof data !== 'object' || typeof data.type !== 'string') return;
      handleMessage(data);
    } catch (err) { report('handleMessage', err); }
    try { hardPruneLog(); } catch (_) {}
    try { tripMemoryEmergency(); } catch (_) {}
  });

  bootLog('wiring-complete');

  // Show the welcome panel immediately so the user sees something while
  // the backend is booting / sending the first `state` message.
  try { renderWelcome(); bootLog('welcome-rendered'); }
  catch (err) { bootLog('welcome-FAILED', err && err.message); report('renderWelcome', err); }

  try { vscode.postMessage({ type: 'ready' }); bootLog('ready-posted'); }
  catch (err) { bootLog('ready-post-FAILED', err && err.message); }
})();

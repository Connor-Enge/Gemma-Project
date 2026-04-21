/**
 * Translates raw error strings into sentences a non-technical user can act on.
 * Keep rules narrow — only rewrite what we're confident about. Anything else
 * falls through with a gentle wrapper so we never hide the original detail.
 */

export function humanize(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return "Something went wrong, but I didn't get any details.";

  // Network: Ollama/OpenAI server not running
  if (/ECONNREFUSED|connect\s+ECONNREFUSED|Connection refused/i.test(s)) {
    const port = /:(\d+)/.exec(s)?.[1];
    const where = port ? `on port ${port}` : '';
    return [
      `I couldn't reach the brain ${where}.`.replace(/\s+/g, ' ').trim(),
      "If you're using Ollama, open a terminal and run: ollama serve",
      "Then try again."
    ].join('\n');
  }

  // DNS / host not found
  if (/ENOTFOUND|getaddrinfo/i.test(s)) {
    return "I couldn't find the server address. Check the endpoint in settings (Gemma Coder → Endpoint).";
  }

  // Timeout
  if (/ETIMEDOUT|timed? ?out|Request timeout/i.test(s)) {
    return "The server took too long to answer. It might be busy loading the model — wait a few seconds and try again.";
  }

  // Model not found
  if (/model.*not found|no such model|pull the model/i.test(s)) {
    return [
      "The model I was asked to use isn't installed.",
      "If you're using Ollama: open a terminal and run  ollama pull gemma-code  (or use the Pick Model menu to choose one that's already installed)."
    ].join('\n');
  }

  // Context / token overflow
  if (/context (length|window).*exceed|too many tokens|context overflow/i.test(s)) {
    return "The conversation got too long for the model to hold in memory. Start a new session and try again.";
  }

  // Auth / API key — include the endpoint + apiStyle context when it's in
  // the raw error so the user can jump straight to the broken setting
  // rather than guessing which of the 3 related settings is wrong.
  const ctx = extractEndpointContext(s);
  if (/401|unauthori[sz]ed|invalid api key|incorrect api key/i.test(s)) {
    return [
      `The server rejected the API key.${ctx.suffix}`,
      'Fix: check `gemmaCoder.apiKey` in settings.',
      ctx.isLocalhost
        ? 'This endpoint looks local — you probably meant apiStyle=`ollama-generate` (no key needed). Switch via /settings or the chat header.'
        : ''
    ].filter(Boolean).join('\n');
  }
  if (/403|forbidden/i.test(s)) {
    return [
      `The server refused the request (403).${ctx.suffix}`,
      ctx.isLocalhost
        ? 'That endpoint looks local — Ollama doesn\'t use API keys. Set `gemmaCoder.apiStyle` to `ollama-generate` (or `ollama`) in settings, leave `apiKey` blank. If you recently switched providers, this is usually the cause.'
        : 'Fix: your API key lacks permission for this model. Check both `gemmaCoder.apiKey` and `gemmaCoder.model` in settings.'
    ].filter(Boolean).join('\n');
  }

  // Rate limit
  if (/429|rate limit|too many requests/i.test(s)) {
    return "The server is asking me to slow down. Wait a few seconds and try again.";
  }

  // Generic HTTP error — only match when the 3-digit code actually appears in
  // HTTP-context wording. Previously this matched any 3-digit number anywhere
  // in the string, so JSON-parse errors like "at position 834" got
  // mis-classified as "The server returned an error (834)".
  const http = /(?:HTTP[\s/]*|status[: ]*|code[: ]*|returned[: ]*)(\d{3})\b/i.exec(s);
  if (http && Number(http[1]) >= 400) {
    return `The server returned an error (${http[1]}). Try again in a moment; if it keeps happening, check the endpoint and model settings.`;
  }

  // Cancellation — not really an error
  if (/Cancelled\.?$|AbortError|operation was aborted/i.test(s)) {
    return 'Stopped.';
  }

  // Workspace not open
  if (/Open a folder first/i.test(s)) {
    return 'Open a project folder first, then try again. Use File → Open Folder.';
  }

  // Max iterations (agent stuck)
  if (/max iterations|Hit max iterations/i.test(s)) {
    return "I tried a lot of steps but couldn't finish on my own. Try describing the task in smaller pieces.";
  }

  // Tool / file path error
  if (/Path escapes workspace/i.test(s)) {
    return "I tried to touch a file outside the project folder. That's blocked for safety.";
  }

  // Silent drop — empty model turn, usually a tool-call parser miss
  if (/model responded with nothing/i.test(s)) return s;

  // Generic fallback: keep original but soften the prefix
  return `Something went wrong: ${s}`;
}

/**
 * Pull endpoint info out of a raw error string if gemmaClient wrote it
 * there (format: `HTTP 403 from http://host:port/path (apiStyle=X, apiKey=Y)...`).
 * Used to make auth errors actually actionable — tells the user which
 * endpoint to fix instead of a generic "check settings".
 */
function extractEndpointContext(raw: string): { suffix: string; isLocalhost: boolean; apiStyle: string; apiKeySet: boolean } {
  const m = /from\s+(https?:\/\/[^\s]+?)\s+\(apiStyle=([^,]+),\s+apiKey=(set|MISSING)\)/.exec(raw);
  if (!m) return { suffix: '', isLocalhost: false, apiStyle: '', apiKeySet: false };
  const url = m[1];
  const apiStyle = m[2];
  const apiKeySet = m[3] === 'set';
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { host = ''; }
  const isLocalhost = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  return {
    suffix: ` (endpoint: ${url}, apiStyle=${apiStyle}, apiKey=${apiKeySet ? 'set' : 'MISSING'})`,
    isLocalhost,
    apiStyle,
    apiKeySet
  };
}

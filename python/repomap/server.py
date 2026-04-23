"""RepoMap service — skill-aware context ranker inspired by Aider's RepoMap.

Vertical C week 6. The V1 ranker is deliberately simpler than Aider's
PageRank-over-AST approach: we score files by lexical overlap with the
query plus a reuse boost for files that import/are-imported-by other
high-scoring files. This works well enough for ≤50K file workspaces and
keeps the service stdlib-only (no tree-sitter deps).

Protocol (line-delimited JSON over stdin/stdout, same as router/server.py):

    Request:  {"id": "1", "method": "map", "params": {
                   "workspaceRoot": "...",
                   "query": "auth middleware",
                   "budgetFiles": 10,
                   "include": ["ts", "py", "go", ...],
                   "excludeDirs": [...]
               }}
    Response: {"id": "1", "result": {
                   "files": [
                       {"path": "src/auth/middleware.ts",
                        "score": 12.3,
                        "reasons": ["matches 'middleware'", "imports `authz`"]}
                   ],
                   "truncated": false
               }}

Stdin EOF = shutdown. Keeps a warm in-memory index per workspaceRoot to
avoid re-walking on every request (invalidated via the `invalidate`
method, which the extension calls on fileWatcher hits).
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


DEFAULT_INCLUDES = {
    "ts", "tsx", "js", "jsx", "mjs", "cjs",
    "py", "go", "rs", "java", "kt", "scala",
    "rb", "php", "swift", "c", "cc", "cpp", "h", "hpp",
    "md", "yaml", "yml", "toml", "json"
}
DEFAULT_EXCLUDES = {
    "node_modules", ".git", ".venv", "venv", "env",
    "dist", "build", "out", "out-test", "target",
    "__pycache__", ".next", ".nuxt", ".svelte-kit",
    "coverage", ".cache", ".turbo", "vendored-skills"
}
MAX_FILES = 50_000
MAX_FILE_BYTES = 500_000   # skip files larger than this when indexing


@dataclass
class IndexedFile:
    path: str
    tokens: set[str]
    imports: set[str]        # crude: every quoted string the file mentions
    size: int


@dataclass
class Workspace:
    root: str
    files: list[IndexedFile] = field(default_factory=list)
    built_at: float = 0.0


INDEX: dict[str, Workspace] = {}


def handle_map(params: dict[str, Any]) -> dict[str, Any]:
    root = params.get("workspaceRoot") or ""
    query = params.get("query") or ""
    budget = int(params.get("budgetFiles") or 10)
    include = set(params.get("include") or DEFAULT_INCLUDES)
    exclude_dirs = set(params.get("excludeDirs") or DEFAULT_EXCLUDES)

    if not root or not Path(root).is_dir():
        return {"files": [], "truncated": False, "error": "invalid workspaceRoot"}

    ws = INDEX.get(root)
    if ws is None or ws_needs_refresh(ws):
        ws = build_index(root, include, exclude_dirs)
        INDEX[root] = ws

    scored = score_files(ws, query)
    top = scored[:budget]
    return {
        "files": [{"path": p, "score": round(s, 3), "reasons": r} for p, s, r in top],
        "truncated": len(scored) > len(top)
    }


def handle_invalidate(params: dict[str, Any]) -> dict[str, Any]:
    root = params.get("workspaceRoot") or ""
    INDEX.pop(root, None)
    return {"invalidated": root}


def ws_needs_refresh(ws: Workspace) -> bool:
    # Simple TTL — 5 minutes. Real invalidation comes from `invalidate`.
    return (time.time() - ws.built_at) > 300


def build_index(root: str, include: set[str], exclude_dirs: set[str]) -> Workspace:
    ws = Workspace(root=root, built_at=time.time())
    count = 0
    for path in iter_files(Path(root), include, exclude_dirs):
        if count >= MAX_FILES:
            break
        try:
            st = path.stat()
            if st.st_size > MAX_FILE_BYTES:
                continue
            text = path.read_text(encoding="utf-8", errors="replace")
        except Exception:
            continue
        ws.files.append(IndexedFile(
            path=str(path.relative_to(root)).replace(os.sep, "/"),
            tokens=tokenize(text),
            imports=collect_imports(text),
            size=st.st_size
        ))
        count += 1
    return ws


def iter_files(root: Path, include: set[str], exclude_dirs: set[str]):
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in exclude_dirs and not d.startswith(".")]
        for fn in filenames:
            ext = fn.rsplit(".", 1)[-1].lower() if "." in fn else ""
            if ext in include or fn.lower() in {"dockerfile", "makefile"}:
                yield Path(dirpath) / fn


def tokenize(text: str) -> set[str]:
    # Identifiers, kebab-case words, and bare lowercase words.
    return set(re.findall(r"[a-zA-Z_][a-zA-Z0-9_\-]{2,}", text.lower()))


def collect_imports(text: str) -> set[str]:
    out: set[str] = set()
    # TS/JS: import x from 'y'
    for m in re.finditer(r"from\s+['\"]([^'\"]+)['\"]", text):
        out.add(m.group(1))
    # TS/JS: require('y')
    for m in re.finditer(r"require\(\s*['\"]([^'\"]+)['\"]\s*\)", text):
        out.add(m.group(1))
    # Python: import a.b / from a import b
    for m in re.finditer(r"(?:from|import)\s+([a-zA-Z0-9_.]+)", text):
        out.add(m.group(1))
    return out


def score_files(ws: Workspace, query: str) -> list[tuple[str, float, list[str]]]:
    q_tokens = tokenize(query)
    if not q_tokens:
        return []

    raw: list[tuple[str, float, list[str]]] = []
    path_hits: dict[str, float] = {}

    for f in ws.files:
        reasons: list[str] = []
        score = 0.0

        # Path-component matches — filename hits weigh heaviest.
        path_lower = f.path.lower()
        path_components = tokenize(path_lower.replace("/", " ").replace(".", " "))
        path_overlap = q_tokens & path_components
        if path_overlap:
            score += 4.0 * len(path_overlap)
            reasons.append(f"path matches {sorted(path_overlap)}")

        # Body token overlap.
        overlap = q_tokens & f.tokens
        if overlap:
            score += len(overlap)
            reasons.append(f"body matches {sorted(list(overlap))[:3]}")

        if score > 0:
            raw.append((f.path, score, reasons))
            path_hits[f.path] = score

    # Second pass: reuse boost — files imported by high-scoring files bump up.
    by_path = {f.path: f for f in ws.files}
    for path, base_score, reasons in list(raw):
        imports = by_path[path].imports
        for imp in imports:
            # Resolve crudely: match any indexed file whose path ends with
            # `<imp>.<ext>` or contains `<imp>/`.
            for cand, cand_score in list(path_hits.items()):
                if cand == path:
                    continue
                if cand.endswith(f"/{imp}") or cand.endswith(f"/{imp}.ts") or \
                   cand.endswith(f"/{imp}.js") or cand.endswith(f"/{imp}.py"):
                    path_hits[path] = path_hits.get(path, 0) + 0.2 * cand_score

    # Merge the reuse boost into scores.
    merged: dict[str, tuple[float, list[str]]] = {}
    for p, s, r in raw:
        final = path_hits.get(p, s)
        if final > s:
            r.append(f"reuse boost: +{final - s:.2f}")
        merged[p] = (final, r)

    ordered = sorted(
        ((p, s, r) for p, (s, r) in merged.items()),
        key=lambda x: -x[1]
    )
    return ordered


HANDLERS = {
    "map": handle_map,
    "invalidate": handle_invalidate,
    "ping": lambda _p: {"ok": True}
}


def handle(line: str) -> str:
    try:
        req = json.loads(line)
    except json.JSONDecodeError as exc:
        return json.dumps({"id": None, "error": {"code": "parse", "message": str(exc)}})
    req_id = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}
    fn = HANDLERS.get(method)
    if fn is None:
        return json.dumps({"id": req_id, "error": {"code": "unknown-method", "message": method}})
    try:
        result = fn(params)
    except Exception as exc:  # noqa: BLE001 — surface everything
        return json.dumps({"id": req_id, "error": {"code": "handler", "message": str(exc)}})
    return json.dumps({"id": req_id, "result": result})


def main() -> int:
    sys.stderr.write("[repomap] ready\n")
    sys.stderr.flush()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        sys.stdout.write(handle(line) + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Skill router service — FunctionGemma-270M over stdio JSON-RPC.

Vertical C week 1 skeleton. Real inference (llama-cpp-python) and the
hierarchical router land in week 3. This file intentionally stays tiny
so the extension's spawn-and-handshake path can be exercised earlier.

Protocol (line-delimited JSON over stdin/stdout):

    Request:  {"id": "1", "method": "route", "params": {...}}
    Response: {"id": "1", "result": {"domain": "...", "skillName": "...",
                                     "confidence": 0.0, "reason": "..."}}
    Error:    {"id": "1", "error": {"code": "string", "message": "..."}}

Stdin EOF => clean shutdown. Any protocol violation is logged to stderr
and the process exits non-zero so `routerBridge.ts` can restart it.
"""

from __future__ import annotations

import json
import sys
from typing import Any


def route(_params: dict[str, Any]) -> dict[str, Any]:
    # Week 1 stub: no match. Week 3 wires FunctionGemma-270M and a
    # 12-domain hierarchical classifier (research §29.3).
    return {
        "domain": None,
        "skillName": None,
        "confidence": 0.0,
        "reason": "router stub (week 1) — no model loaded yet",
    }


HANDLERS = {
    "route": route,
    "ping": lambda _params: {"ok": True},
}


def handle(line: str) -> str:
    try:
        req = json.loads(line)
    except json.JSONDecodeError as exc:
        return json.dumps({"id": None, "error": {"code": "parse", "message": str(exc)}})

    req_id = req.get("id")
    method = req.get("method")
    params = req.get("params", {}) or {}

    handler = HANDLERS.get(method)
    if handler is None:
        return json.dumps({"id": req_id, "error": {"code": "unknown-method", "message": method}})

    try:
        result = handler(params)
    except Exception as exc:  # noqa: BLE001 — surface everything
        return json.dumps({"id": req_id, "error": {"code": "handler", "message": str(exc)}})

    return json.dumps({"id": req_id, "result": result})


def main() -> int:
    sys.stderr.write("[router] stub started (week 1)\n")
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

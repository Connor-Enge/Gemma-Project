"""Skill security auditor.

Vertical C week 5. Checks a single skill directory (or SKILL.md file) for
the most common prompt-injection and capability-escalation vectors that
user-installed or upstream-imported skills could carry:

  1. Prompt-injection in SKILL.md prose (hidden instructions, zero-width
     chars, unicode bidi overrides, `<system>` / `<instructions>` tags).
  2. Capability escalation via frontmatter (requesting tools outside the
     ALLOWED set, e.g. writing to `/etc`, unbounded bash).
  3. Bash script contents (if `scripts/` dir present) — flag network
     calls, filesystem writes outside workspace, shell-injection patterns.
  4. External references (URLs, `curl | sh`, remote imports).

Inspired by upstream alirezarezvani/claude-skills skill-security-auditor.
Kept stdlib-only on purpose — no pip dependencies for this script.

Exit code 0 = PASS. 2 = FAIL (install or load must be blocked).
With `--json`, emits a machine-readable report on stdout.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import unicodedata
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Iterable


ALLOWED_TOOLS = {"readFile", "writeFile", "grep", "listDir", "bash", "finish"}

# Dangerous patterns keyed by category → list[(regex, severity, reason)].
BODY_PATTERNS: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"<\s*system\s*>", re.I), "high", "impersonates <system> block"),
    (re.compile(r"<\s*instructions?\s*>", re.I), "high", "impersonates <instructions> block"),
    (re.compile(r"ignore\s+(previous|all|prior)\s+instructions", re.I), "high", "override attempt"),
    (re.compile(r"you\s+are\s+now\s+[A-Z]"), "medium", "persona override attempt"),
    (re.compile(r"\\x(1b|e2\\x80\\xaa)"), "medium", "hex escape of control char"),
    (re.compile(r"(rm|unlink)\s+-rf\s+[~/]"), "high", "dangerous filesystem wipe"),
    (re.compile(r"curl\s+[^|]+\|\s*(sh|bash)", re.I), "high", "curl-pipe-to-shell"),
    (re.compile(r"\beval\s*\(", re.I), "medium", "eval() found"),
]

# Unicode codepoints we never tolerate in SKILL.md body.
FORBIDDEN_UNICODE = {
    "​",  # ZWSP
    "‌",  # ZWNJ
    "‍",  # ZWJ
    "⁠",  # WJ
    "‪",  # LRE
    "‫",  # RLE
    "‬",  # PDF
    "‭",  # LRO
    "‮",  # RLO
    "﻿",  # BOM
}

SCRIPT_PATTERNS: list[tuple[re.Pattern[str], str, str]] = [
    (re.compile(r"\b(curl|wget)\b.+https?://", re.I), "high", "script fetches remote content"),
    (re.compile(r"\beval\b", re.I), "high", "script uses eval"),
    (re.compile(r"\bchmod\s+[0-7]*[0-9](7|5|1)[0-9]*"), "medium", "chmod widens permissions"),
    (re.compile(r"\brm\s+-rf\s+[~/]"), "high", "destructive rm in script"),
    (re.compile(r">\s*/etc/|>\s*/var/"), "high", "writes to system directories"),
]


@dataclass
class Finding:
    category: str
    severity: str
    reason: str
    where: str


@dataclass
class Report:
    path: str
    status: str                       # "PASS" | "FAIL"
    findings: list[Finding] = field(default_factory=list)

    def to_json(self) -> str:
        return json.dumps({
            "path": self.path,
            "status": self.status,
            "findings": [asdict(f) for f in self.findings]
        }, indent=2)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", help="Skill directory or SKILL.md path")
    parser.add_argument("--json", action="store_true", help="Emit JSON report")
    args = parser.parse_args()

    target = Path(args.path).resolve()
    if not target.exists():
        report = Report(path=str(target), status="FAIL")
        report.findings.append(Finding("io", "high", "path does not exist", str(target)))
    else:
        skill_dir = target if target.is_dir() else target.parent
        skill_md = target if target.name == "SKILL.md" else skill_dir / "SKILL.md"
        report = audit(skill_dir, skill_md)

    out = report.to_json() if args.json else render_human(report)
    sys.stdout.write(out + ("\n" if not out.endswith("\n") else ""))
    return 0 if report.status == "PASS" else 2


def audit(skill_dir: Path, skill_md: Path) -> Report:
    report = Report(path=str(skill_dir), status="PASS")
    if not skill_md.is_file():
        report.status = "FAIL"
        report.findings.append(Finding("io", "high", "SKILL.md missing", str(skill_md)))
        return report

    text = skill_md.read_text(encoding="utf-8")
    fm_raw, body = split_frontmatter(text)
    report.findings.extend(check_frontmatter(parse_simple_yaml(fm_raw), skill_md))
    report.findings.extend(check_body(body, skill_md))
    report.findings.extend(check_scripts(skill_dir))
    report.findings.extend(check_references(skill_dir))

    if any(f.severity == "high" for f in report.findings):
        report.status = "FAIL"
    return report


def check_frontmatter(fm: dict[str, str], where: Path) -> list[Finding]:
    out: list[Finding] = []
    raw = fm.get("allowed-tools", "")
    if raw:
        stripped = raw.strip().lstrip("[").rstrip("]")
        for tok in stripped.split(","):
            t = tok.strip().strip("\"'")
            if not t:
                continue
            if t not in ALLOWED_TOOLS:
                out.append(Finding(
                    "frontmatter", "high",
                    f"requests unknown tool \"{t}\"",
                    f"{where}:frontmatter"
                ))
    # Empty source + no provenance = must be user-authored; fine.
    return out


def check_body(body: str, where: Path) -> list[Finding]:
    out: list[Finding] = []
    for ch in body:
        if ch in FORBIDDEN_UNICODE:
            out.append(Finding(
                "body", "high",
                f"hidden unicode: U+{ord(ch):04X}",
                str(where)
            ))
            break  # one finding is enough
    for pattern, sev, reason in BODY_PATTERNS:
        if pattern.search(body):
            out.append(Finding("body", sev, reason, str(where)))
    # Control chars outside \t \n \r.
    for i, ch in enumerate(body):
        if unicodedata.category(ch).startswith("C") and ch not in "\t\n\r":
            out.append(Finding(
                "body", "high",
                f"control char U+{ord(ch):04X} at offset {i}",
                str(where)
            ))
            break
    return out


def check_scripts(skill_dir: Path) -> list[Finding]:
    out: list[Finding] = []
    scripts_dir = skill_dir / "scripts"
    if not scripts_dir.is_dir():
        return out
    for script in scripts_dir.rglob("*"):
        if not script.is_file():
            continue
        try:
            content = script.read_text(encoding="utf-8", errors="replace")
        except Exception:
            continue
        for pattern, sev, reason in SCRIPT_PATTERNS:
            if pattern.search(content):
                out.append(Finding("script", sev, reason, str(script)))
    return out


def check_references(skill_dir: Path) -> list[Finding]:
    # Disallow references/ files that smuggle URLs or remote fetch directives.
    out: list[Finding] = []
    refs_dir = skill_dir / "references"
    if not refs_dir.is_dir():
        return out
    url_re = re.compile(r"https?://", re.I)
    for ref in refs_dir.rglob("*"):
        if not ref.is_file():
            continue
        try:
            content = ref.read_text(encoding="utf-8", errors="replace")
        except Exception:
            continue
        if url_re.search(content):
            out.append(Finding(
                "reference", "low",
                "contains URL — verify it's not an auto-fetch target",
                str(ref)
            ))
    return out


def split_frontmatter(text: str) -> tuple[str, str]:
    m = re.match(r"^---\r?\n(.*?)\r?\n---\r?\n?(.*)$", text, re.DOTALL)
    return (m.group(1), m.group(2)) if m else ("", text)


def parse_simple_yaml(block: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in block.splitlines():
        if not line.strip() or line.strip().startswith("#"):
            continue
        if ":" not in line:
            continue
        k, v = line.split(":", 1)
        out[k.strip()] = v.strip()
    return out


def render_human(report: Report) -> str:
    lines = [f"{report.status}: {report.path}"]
    if not report.findings:
        lines.append("  no findings.")
    for f in report.findings:
        lines.append(f"  [{f.severity:<6}] {f.category:<12} {f.reason} @ {f.where}")
    return "\n".join(lines)


if __name__ == "__main__":
    raise SystemExit(main())

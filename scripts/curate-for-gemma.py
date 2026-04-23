"""curate-for-gemma — transform upstream Claude skills into Gemma-ready skills.

Vertical C week 4. Runs the four transformations from research §22:
  22.1 Shrink SKILL.md bodies to <500 lines (keep procedure, move theory
       to references/).
  22.2 Inject Gemma-extended frontmatter (allowed-tools, grammar,
       trigger-phrases, priority, fine-tune-tag, mode-restrictions, source).
  22.3 Replace Claude tool names with Gemma tool names.
  22.4 Generate per-skill GBNF grammar from allowed-tools.

Input:  a directory of upstream skills (cloned + pinned SHA).
Output: a curated tree under `vendored-skills/<domain>/<skill>/...` with
        SKILL.md + grammar.gbnf per skill.

CLI:
    python scripts/curate-for-gemma.py \
        --upstream <path-to-upstream-checkout> \
        --out vendored-skills \
        --pin <git-sha-or-tag> \
        [--limit <n>] [--only <skill>] [--dry-run]

Exit codes: 0 = success, 1 = input error, 2 = transformation error.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable

# --- Transform 22.3: Claude → Gemma tool rename ---
CLAUDE_TO_GEMMA_TOOLS: dict[str, str] = {
    "Read": "readFile",
    "Grep": "grep",
    "Glob": "listDir",
    "LS": "listDir",
    "Bash": "bash",
    "Write": "writeFile",
    "Edit": "writeFile",
    "MultiEdit": "writeFile",
    "NotebookEdit": "writeFile",
    "WebFetch": "",       # dropped — no web tool in V1
    "WebSearch": "",
    "Task": "",           # Claude's agent subtool — we don't expose
    "TodoWrite": "",      # agent-internal in our build
    "ExitPlanMode": "",
    "BashOutput": "",
    "KillShell": "",
}

# Known Gemma tool universe (everything else gets flagged as unknown).
KNOWN_GEMMA_TOOLS = {
    "readFile", "writeFile", "grep", "listDir", "bash", "finish"
}

# --- Transform 22.1: line budget ---
LINE_BUDGET = 500
# Section headings we move to references/ when over budget.
MOVABLE_SECTIONS = (
    "# Background", "# Theory", "# History", "# Rationale", "# Tradeoffs",
    "# Evaluation frameworks", "# Deep dive", "# Appendix", "# Further reading"
)


@dataclass
class TransformResult:
    skill_name: str
    domain: str
    out_dir: Path
    lines_before: int
    lines_after: int
    tools_renamed: list[str] = field(default_factory=list)
    tools_dropped: list[str] = field(default_factory=list)
    references_emitted: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--upstream", required=True, help="path to upstream skills checkout")
    parser.add_argument("--out", required=True, help="output dir (e.g. vendored-skills)")
    parser.add_argument("--pin", required=True, help="upstream git SHA or tag (for source: provenance)")
    parser.add_argument("--limit", type=int, default=0, help="process at most N skills (0 = all)")
    parser.add_argument("--only", default="", help="comma-separated skill names to include")
    parser.add_argument("--dry-run", action="store_true", help="print what would change, don't write")
    args = parser.parse_args()

    upstream = Path(args.upstream).resolve()
    if not upstream.is_dir():
        print(f"error: --upstream not a directory: {upstream}", file=sys.stderr)
        return 1
    out = Path(args.out).resolve()

    only = {s.strip() for s in args.only.split(",") if s.strip()}
    skills = list(discover_upstream(upstream))
    if only:
        skills = [s for s in skills if s["name"] in only]
    if args.limit > 0:
        skills = skills[: args.limit]

    results: list[TransformResult] = []
    for spec in skills:
        try:
            r = transform_one(spec, out, args.pin, args.dry_run)
            results.append(r)
        except Exception as exc:  # noqa: BLE001 — record and keep going
            print(f"FAIL {spec['name']}: {exc}", file=sys.stderr)
            return 2

    print(json.dumps({
        "count": len(results),
        "dry_run": args.dry_run,
        "skills": [
            {
                "name": r.skill_name,
                "domain": r.domain,
                "lines_before": r.lines_before,
                "lines_after": r.lines_after,
                "renamed": r.tools_renamed,
                "dropped": r.tools_dropped,
                "references": r.references_emitted,
                "warnings": r.warnings
            }
            for r in results
        ]
    }, indent=2))
    return 0


def discover_upstream(root: Path) -> Iterable[dict]:
    """Find SKILL.md files under root. Yields {name, domain, skill_file, dir}."""
    for skill_md in sorted(root.rglob("SKILL.md")):
        rel = skill_md.relative_to(root)
        parts = rel.parts
        # Expect <root>/<domain>/<skill>/SKILL.md OR <root>/<skill>/SKILL.md.
        if len(parts) == 3:
            domain, name = parts[0], parts[1]
        elif len(parts) == 2:
            domain, name = "", parts[0]
        else:
            continue
        yield {
            "name": name,
            "domain": domain,
            "skill_file": skill_md,
            "dir": skill_md.parent
        }


def transform_one(spec: dict, out: Path, pin: str, dry_run: bool) -> TransformResult:
    src_dir = spec["dir"]
    domain = spec["domain"] or "misc"
    name = spec["name"]

    text = spec["skill_file"].read_text(encoding="utf-8")
    fm_raw, body_raw = split_frontmatter(text)
    fm = parse_simple_yaml(fm_raw)

    # Apply 22.3 first — body depends on final tool names.
    body, renamed, dropped = rewrite_tool_names(body_raw)

    # Apply 22.1 — line budget + reference extraction.
    lines_before = body.count("\n") + 1
    body, references = shrink_body(body)
    lines_after = body.count("\n") + 1

    # Apply 22.2 — inject extended frontmatter.
    allowed_tools = derive_allowed_tools(fm.get("allowed-tools"), renamed)
    out_fm = {
        "name": name,
        "description": fm.get("description", "").strip() or f"Curated skill {name}.",
        "allowed-tools": "[" + ", ".join(allowed_tools) + "]",
        "trigger-phrases": derive_trigger_phrases(name, body),
        "priority": "medium",
        "source": f"upstream@{pin}",
        "grammar": "grammar.gbnf" if allowed_tools else "",
        "fine-tune-tag": f"{name}-v1",
        "mode-restrictions": "[code]" if domain == "engineering" else "[]"
    }
    # Drop empty-string fields so we don't write `grammar: ` with no value.
    out_fm = {k: v for k, v in out_fm.items() if v != ""}

    # Apply 22.4 — generate grammar.
    grammar = generate_grammar(allowed_tools)

    # Compose final SKILL.md.
    body_final = apply_references_footer(body, references)
    skill_md = serialize(out_fm, body_final)

    out_skill_dir = out / domain / name
    warnings: list[str] = []
    if not dry_run:
        out_skill_dir.mkdir(parents=True, exist_ok=True)
        (out_skill_dir / "SKILL.md").write_text(skill_md, encoding="utf-8")
        if grammar:
            (out_skill_dir / "grammar.gbnf").write_text(grammar, encoding="utf-8")
        for ref_name, ref_body in references.items():
            refs_dir = out_skill_dir / "references"
            refs_dir.mkdir(exist_ok=True)
            (refs_dir / ref_name).write_text(ref_body, encoding="utf-8")
    else:
        warnings.append("dry run — no files written")

    return TransformResult(
        skill_name=name,
        domain=domain,
        out_dir=out_skill_dir,
        lines_before=lines_before,
        lines_after=lines_after,
        tools_renamed=renamed,
        tools_dropped=dropped,
        references_emitted=list(references.keys()),
        warnings=warnings
    )


# ---------------- helpers ----------------

def split_frontmatter(text: str) -> tuple[str, str]:
    match = re.match(r"^---\r?\n(.*?)\r?\n---\r?\n?(.*)$", text, re.DOTALL)
    if not match:
        return "", text
    return match.group(1), match.group(2)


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


def rewrite_tool_names(body: str) -> tuple[str, list[str], list[str]]:
    renamed: list[str] = []
    dropped: list[str] = []
    result = body
    for claude, gemma in CLAUDE_TO_GEMMA_TOOLS.items():
        if claude not in result:
            continue
        if gemma == "":
            dropped.append(claude)
            # Replace with a neutral placeholder rather than deleting — preserves
            # surrounding prose structure.
            result = re.sub(rf"\b{re.escape(claude)}\b", "(tool-unavailable)", result)
        else:
            renamed.append(f"{claude}→{gemma}")
            result = re.sub(rf"\b{re.escape(claude)}\b", gemma, result)
    return result, renamed, dropped


def shrink_body(body: str) -> tuple[str, dict[str, str]]:
    lines = body.splitlines()
    if len(lines) <= LINE_BUDGET:
        return body, {}

    kept: list[str] = []
    references: dict[str, str] = {}
    moving = False
    move_name = ""
    move_buf: list[str] = []

    for line in lines:
        heading = line.strip()
        if any(heading.startswith(h) for h in MOVABLE_SECTIONS):
            if moving and move_buf:
                references[f"{move_name}.md"] = "\n".join(move_buf).strip() + "\n"
            moving = True
            move_name = re.sub(r"[^a-z0-9]+", "-", heading.lstrip("# ").lower()).strip("-")
            move_buf = [heading]
            continue
        if moving and heading.startswith("# "):
            # Next top-level heading ends the moving block.
            references[f"{move_name}.md"] = "\n".join(move_buf).strip() + "\n"
            moving = False
            move_name = ""
            move_buf = []
            kept.append(line)
            continue
        if moving:
            move_buf.append(line)
        else:
            kept.append(line)

    if moving and move_buf:
        references[f"{move_name}.md"] = "\n".join(move_buf).strip() + "\n"

    # If still over budget after extracting references, truncate with a
    # pointer. Prefer never silently losing content.
    if len(kept) > LINE_BUDGET:
        kept = kept[:LINE_BUDGET] + [
            "",
            "_(curator: trimmed to LINE_BUDGET; full upstream preserved under references/full.md)_"
        ]
        references["full.md"] = body

    return "\n".join(kept).strip() + "\n", references


def derive_allowed_tools(raw: str | None, renamed: list[str]) -> list[str]:
    tools: list[str] = []
    if raw:
        # Parse [a, b, c] or "a, b, c"
        stripped = raw.strip().lstrip("[").rstrip("]")
        for tok in stripped.split(","):
            t = tok.strip().strip("\"'")
            if not t:
                continue
            t = CLAUDE_TO_GEMMA_TOOLS.get(t, t)
            if t in KNOWN_GEMMA_TOOLS:
                tools.append(t)
    # Every skill ends with finish().
    if "finish" not in tools:
        tools.append("finish")
    # De-dup, preserve order.
    seen: set[str] = set()
    out: list[str] = []
    for t in tools:
        if t in seen:
            continue
        seen.add(t)
        out.append(t)
    return out


def derive_trigger_phrases(name: str, body: str) -> str:
    # Heuristic: split the skill name on hyphens + first prominent noun from body.
    words = re.split(r"[-_]", name)
    words = [w for w in words if len(w) > 2]
    phrases = sorted(set(words))[:8]
    return "[" + ", ".join(phrases) + "]"


def generate_grammar(allowed_tools: list[str]) -> str:
    if not allowed_tools:
        return ""
    rules = ["root ::= tool-call"]
    tool_names = " | ".join(f'"{t}"' for t in allowed_tools)
    rules.append(f"tool-call ::= {tool_names} \"(\" args? \")\"")
    rules.append('args ::= [^)]*')
    return "\n".join(rules) + "\n"


def apply_references_footer(body: str, references: dict[str, str]) -> str:
    if not references:
        return body
    footer = "\n## References\n"
    for name in sorted(references):
        footer += f"- [{name}](./references/{name})\n"
    return body.rstrip() + "\n" + footer


def serialize(fm: dict[str, str], body: str) -> str:
    lines = ["---"]
    for k, v in fm.items():
        lines.append(f"{k}: {v}")
    lines.append("---")
    lines.append("")
    lines.append(body.strip())
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    raise SystemExit(main())

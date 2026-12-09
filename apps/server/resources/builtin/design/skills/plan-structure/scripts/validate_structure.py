#!/usr/bin/env python3
"""Validate a structure-selection decision."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, NoReturn

# Keep UTF-8 output stable on Windows consoles with legacy code pages.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

GRAMMARS = {
    "identity-profile",
    "chronological-ledger",
    "writing-index",
    "portfolio-index",
    "product-service",
    "collection-catalog",
    "institution-information",
    "task-workflow",
    "data-overview",
    "justified-hybrid",
}
NAV_MODES = {"none", "linear", "anchor", "global", "filter", "mixed"}
STATUSES = {"final", "provisional"}
# Same rule as the schema's pattern for primary_user and primary_task.
UNKNOWN_RE = re.compile(r"\s*[Uu][Nn][Kk][Nn][Oo][Ww][Nn]\.?\s*")


def die(message: str) -> NoReturn:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(2)


def load(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        die(f"file not found: {path}")
    except json.JSONDecodeError as exc:
        die(f"invalid JSON at line {exc.lineno}, column {exc.colno}: {exc.msg}")
    if not isinstance(data, dict):
        die("top-level JSON value must be an object")
    return data


def nonempty_string(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def string_list(value: Any, minimum: int = 0) -> bool:
    return (
        isinstance(value, list)
        and len(value) >= minimum
        and all(nonempty_string(item) for item in value)
    )


def one_of(value: Any, choices: set[str]) -> bool:
    """Membership that reports a list or object as invalid instead of crashing."""
    return isinstance(value, str) and value in choices


def is_unknown(value: Any) -> bool:
    """True for the literal "unknown" written in place of a user or task."""
    return isinstance(value, str) and UNKNOWN_RE.fullmatch(value) is not None


def validate(data: dict[str, Any]) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []

    for field in ("primary_user", "primary_task", "organizing_key", "growth_test"):
        if not nonempty_string(data.get(field)):
            errors.append(f"{field} must be a non-empty string")

    # An absent status means the decision claims to be final.
    status = data.get("status", "final")
    if not one_of(status, STATUSES):
        errors.append(f"status must be one of {sorted(STATUSES)}")
    unknowns = data.get("unknowns")
    open_gaps = isinstance(unknowns, list) and any(nonempty_string(x) for x in unknowns)
    for field in ("primary_user", "primary_task"):
        if is_unknown(data.get(field)):
            if status != "provisional":
                errors.append(f"{field} is unknown, so status must be provisional")
            if not open_gaps:
                errors.append(f"{field} is unknown, so list the gap in unknowns")
    if status == "provisional" and not open_gaps:
        errors.append("a provisional decision must list its open gaps in unknowns")

    grammar = data.get("dominant_grammar")
    if not one_of(grammar, GRAMMARS):
        errors.append(f"dominant_grammar must be one of {sorted(GRAMMARS)}")

    if not string_list(data.get("content_sequence"), minimum=1):
        errors.append("content_sequence must contain at least one non-empty string")
    if not string_list(data.get("responsive_reflow"), minimum=1):
        errors.append("responsive_reflow must contain at least one non-empty string")
    if not string_list(data.get("unknowns"), minimum=0):
        errors.append("unknowns must be an array of strings")

    navigation = data.get("navigation")
    if not isinstance(navigation, dict):
        errors.append("navigation must be an object")
    else:
        if not one_of(navigation.get("mode"), NAV_MODES):
            errors.append(f"navigation.mode must be one of {sorted(NAV_MODES)}")
        if not string_list(navigation.get("items"), minimum=0):
            errors.append("navigation.items must be an array of strings")
        if navigation.get("mode") == "none" and navigation.get("items"):
            warnings.append("navigation.mode is none but items were supplied")

    rejected = data.get("rejected_patterns")
    if not isinstance(rejected, list) or len(rejected) < 2:
        errors.append("rejected_patterns must contain at least two entries")
    else:
        seen: set[str] = set()
        for index, item in enumerate(rejected):
            if not isinstance(item, dict):
                errors.append(f"rejected_patterns[{index}] must be an object")
                continue
            pattern = item.get("pattern")
            if not nonempty_string(pattern):
                errors.append(f"rejected_patterns[{index}].pattern is required")
            elif pattern not in GRAMMARS:
                errors.append(
                    f"rejected_patterns[{index}].pattern must be one of {sorted(GRAMMARS)}"
                )
            elif pattern == grammar:
                errors.append(
                    f"rejected_patterns[{index}].pattern repeats the chosen grammar {grammar!r}"
                )
            elif pattern in seen:
                errors.append(
                    f"rejected_patterns[{index}].pattern repeats {pattern!r}; "
                    "reject two different alternatives"
                )
            else:
                seen.add(pattern)
            if not nonempty_string(item.get("reason")):
                errors.append(f"rejected_patterns[{index}].reason is required")

    justification = data.get("hybrid_justification")
    if grammar == "justified-hybrid" and not nonempty_string(justification):
        errors.append("justified-hybrid requires a non-empty hybrid_justification")
    if grammar != "justified-hybrid" and nonempty_string(justification):
        warnings.append("hybrid_justification is present for a non-hybrid grammar")

    return {
        "valid": not errors,
        "errors": errors,
        "warnings": warnings,
        # Strings are echoed as written; a list, object, or other non-string
        # value is reported as null.
        "dominant_grammar": grammar if isinstance(grammar, str) else None,
        # The effective status: an absent status is reported as final.
        "status": status if isinstance(status, str) else None,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate a structure decision JSON file.")
    parser.add_argument("input", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()

    result = validate(load(args.input))
    rendered = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")
    else:
        sys.stdout.write(rendered)
    return 0 if result["valid"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

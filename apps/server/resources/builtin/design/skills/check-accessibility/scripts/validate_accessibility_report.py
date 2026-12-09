#!/usr/bin/env python3
"""Validate an accessibility report's contract, evidence gates, and coverage.

The result says whether the report lists any blocker. It is never a release
decision or a WCAG conformance claim.
"""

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

STATUSES = {"pass", "fail", "unknown", "not-applicable"}
LEVELS = {"A", "AA", "AAA", "project"}
EVIDENCE_STATES = {"observed", "measured", "inferred", "unknown"}
# A status that records a decision about the criterion. `unknown` means the
# criterion was not checked.
DECIDED_STATUSES = {"pass", "fail", "not-applicable"}

# The criteria behind the SKILL.md "Baseline checks" list, which every review
# considers. Keep this mapping in step with that list and the checklist.
BASELINE_CRITERIA = {
    "1.1.1": "Non-text Content",
    "1.3.1": "Info and Relationships",
    "1.3.2": "Meaningful Sequence",
    "1.4.1": "Use of Color",
    "1.4.3": "Contrast (Minimum)",
    "1.4.4": "Resize Text",
    "1.4.10": "Reflow",
    "1.4.11": "Non-text Contrast",
    "1.4.12": "Text Spacing",
    "2.1.1": "Keyboard",
    "2.1.2": "No Keyboard Trap",
    "2.2.2": "Pause, Stop, Hide",
    "2.3.3": "Animation from Interactions",
    "2.4.3": "Focus Order",
    "2.4.4": "Link Purpose (In Context)",
    "2.4.6": "Headings and Labels",
    "2.4.7": "Focus Visible",
    "2.4.11": "Focus Not Obscured (Minimum)",
    "2.5.1": "Pointer Gestures",
    "2.5.7": "Dragging Movements",
    "2.5.8": "Target Size (Minimum)",
    "3.1.1": "Language of Page",
    "3.3.1": "Error Identification",
    "3.3.2": "Labels or Instructions",
    "3.3.3": "Error Suggestion",
    "4.1.2": "Name, Role, Value",
    "4.1.3": "Status Messages",
}

# Criteria whose pass depends on running the behavior: keyboard operation and
# focus, reflow and text resizing, reduced motion, and status messages. A pass
# needs observed or measured evidence; inferred evidence is rejected.
RUNTIME_CRITERIA = {
    "1.4.4",
    "1.4.10",
    "1.4.12",
    "1.4.13",
    "2.1.1",
    "2.1.2",
    "2.3.3",
    "2.4.3",
    "2.4.7",
    "2.4.11",
    "4.1.3",
}

CRITERION_NUMBER = re.compile(r"(?<![\d.])(\d+\.\d+\.\d+)(?!\.?\d)")
# A runtime criterion number anywhere in the criterion text, with the same
# boundaries as the schema's runtime rule: no digit or dot before it and no
# digit after it. "1.4.3 Contrast (see 1.4.10)" names 1.4.10.
RUNTIME_NUMBER = re.compile(
    r"(?<![0-9.])("
    + "|".join(re.escape(number) for number in sorted(RUNTIME_CRITERIA, key=len, reverse=True))
    + r")(?![0-9])"
)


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


def nonempty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def member(value: Any, allowed: set[str]) -> bool:
    """Membership that reports a list or object as invalid instead of raising."""
    return isinstance(value, str) and value in allowed


def runtime_numbers(value: Any) -> list[str]:
    """Return each runtime criterion number named anywhere in the criterion text."""
    if not isinstance(value, str):
        return []
    found: list[str] = []
    for match in RUNTIME_NUMBER.finditer(value):
        if match.group(1) not in found:
            found.append(match.group(1))
    return found


def criterion_number(value: Any) -> str | None:
    """Return the first WCAG success-criterion number in the criterion text."""
    if not isinstance(value, str):
        return None
    match = CRITERION_NUMBER.search(value)
    return match.group(1) if match else None


def criterion_key(value: str) -> tuple:
    parts = value.split(".")
    if all(part.isdigit() for part in parts):
        return (0, tuple(int(part) for part in parts))
    return (1, value)


def validate(data: dict[str, Any]) -> dict[str, Any]:
    errors: list[str] = []
    blockers: list[str] = []
    warnings: list[str] = []

    if not nonempty(data.get("artifact")):
        errors.append("artifact must be a non-empty string")

    target = data.get("target")
    if not isinstance(target, dict):
        errors.append("target must be an object")
    else:
        if not nonempty(target.get("standard")):
            errors.append("target.standard must be a non-empty string")
        if not member(target.get("level"), LEVELS):
            errors.append(f"target.level must be one of {sorted(LEVELS)}")

    evidence = data.get("evidence")
    if not isinstance(evidence, list) or any(not nonempty(x) for x in evidence):
        errors.append("evidence must be an array of non-empty strings")

    risks = data.get("accepted_risks")
    if not isinstance(risks, list) or any(not nonempty(x) for x in risks):
        errors.append("accepted_risks must be an array of non-empty strings")
        risks = []

    checks = data.get("checks")
    if not isinstance(checks, list) or not checks:
        errors.append("checks must be a non-empty array")
        checks = []

    ids: set[str] = set()
    counts = {status: 0 for status in sorted(STATUSES)}
    checked: set[str] = set()
    check_tags: set[str] = set()

    for index, item in enumerate(checks):
        prefix = f"checks[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{prefix} must be an object")
            continue

        check_id = item.get("id")
        if not nonempty(check_id):
            errors.append(f"{prefix}.id must be a non-empty string")
        elif check_id in ids:
            errors.append(f"duplicate check id: {check_id}")
        else:
            ids.add(check_id)

        for field in ("criterion", "evidence", "impact", "fix", "verification"):
            if not nonempty(item.get(field)):
                errors.append(f"{prefix}.{field} must be a non-empty string")

        level = item.get("level")
        if not member(level, LEVELS):
            errors.append(f"{prefix}.level must be one of {sorted(LEVELS)}")
            level = None

        required = item.get("required")
        if not isinstance(required, bool):
            errors.append(f"{prefix}.required must be boolean")
            required = False

        evidence_state = item.get("evidence_state")
        if not isinstance(evidence_state, str):
            evidence_state = None if "evidence_state" not in item else "invalid"
        if "evidence_state" in item and evidence_state not in EVIDENCE_STATES:
            errors.append(f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)}")

        status = item.get("status")
        if not member(status, STATUSES):
            errors.append(f"{prefix}.status must be one of {sorted(STATUSES)}")
            continue
        counts[status] += 1
        check_tags.add(f"{check_id}:{status}")

        number = criterion_number(item.get("criterion"))
        # The leading number names the criterion for coverage; the runtime pass
        # rule applies when any runtime number appears in the text, as in the
        # schema.
        runtime = runtime_numbers(item.get("criterion"))
        if number is None and nonempty(item.get("criterion")):
            if status == "pass" and evidence_state == "inferred":
                # Any level, project included: without a number the runtime pass
                # rule cannot tell whether the behavior had to be run. A runtime
                # number later in the text is handled by the rule below.
                if not runtime:
                    warnings.append(
                        f"{prefix}: criterion names no WCAG number and passes on inferred "
                        "evidence, so the runtime pass rule cannot check it; start the "
                        "criterion with its number, such as 2.3.3 Animation from "
                        "Interactions for reduced motion, or record observed or measured "
                        "evidence"
                    )
            elif level in {"A", "AA", "AAA"}:
                warnings.append(
                    f"{prefix}: criterion names no WCAG number, so coverage and the runtime "
                    "pass rule cannot read it"
                )
        # A pass resting on absent or unknown evidence does not count as checked.
        evidence_known = evidence_state in EVIDENCE_STATES - {"unknown"}
        if status in DECIDED_STATUSES and (status != "pass" or evidence_known):
            if number:
                checked.add(number)
            elif nonempty(item.get("criterion")):
                checked.add(item["criterion"].strip())

        if status == "pass":
            if "evidence_state" not in item:
                blockers.append(
                    f"{prefix}: a pass without evidence_state counts as unknown evidence "
                    "and cannot clear the check"
                )
            elif evidence_state == "unknown":
                errors.append(f"{prefix}: a passing check cannot have unknown evidence")
            elif evidence_state == "inferred" and runtime:
                subject = (
                    f"a passing {number} check"
                    if runtime == [number]
                    else "a passing check whose criterion names " + ", ".join(runtime)
                )
                errors.append(
                    f"{prefix}: {subject} requires observed or measured evidence; run the "
                    "behavior or record the check as unknown"
                )

        if status == "fail":
            risk_tag = f"{check_id}:{status}"
            suffix = " (accepted risk recorded; owner decision still required)" if risk_tag in risks else ""
            blockers.append(f"{prefix}: failed check is a blocker{suffix}")
        elif required and status == "unknown":
            risk_tag = f"{check_id}:{status}"
            suffix = " (accepted risk recorded; owner decision still required)" if risk_tag in risks else ""
            blockers.append(f"{prefix}: required check is unknown{suffix}")
        evidence_text = item.get("evidence")
        if (
            status == "not-applicable"
            and isinstance(evidence_text, str)
            and evidence_text.strip().lower() in {"n/a", "not applicable"}
        ):
            warnings.append(f"{prefix}: explain why the check is not applicable")
        if status == "not-applicable" and required:
            warnings.append(
                f"{prefix}: a required check is marked not-applicable; say in evidence why "
                "the requirement does not apply to this artifact, or set required to false"
            )

    baseline_not_checked = sorted(set(BASELINE_CRITERIA) - checked, key=criterion_key)
    if baseline_not_checked:
        warnings.append(
            "baseline criteria not checked, so this report does not cover them: "
            + "; ".join(f"{number} {BASELINE_CRITERIA[number]}" for number in baseline_not_checked)
        )

    unused_risks = sorted(set(risks) - check_tags)
    if unused_risks:
        warnings.append("accepted risks not matched to checks: " + ", ".join(unused_risks))

    valid = not errors
    no_reported_blockers = valid and not blockers
    return {
        "valid_report": valid,
        "no_reported_blockers": no_reported_blockers,
        "errors": errors,
        "blockers": blockers,
        "warnings": warnings,
        "status_counts": counts,
        "coverage": {
            "criteria_checked": sorted(checked, key=criterion_key),
            "baseline_not_checked": baseline_not_checked,
        },
        "accepted_risks": risks,
        "note": (
            "This validates the report contract, not the accessibility of the artifact. "
            "no_reported_blockers means only that the report lists no blocker; it is not "
            "release readiness or WCAG conformance."
        ),
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Validate an accessibility report's contract, evidence gates, and coverage. "
            "Exits 0 only when the report is valid and lists no blocker; that is not "
            "release readiness or WCAG conformance."
        )
    )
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
    return 0 if result["no_reported_blockers"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

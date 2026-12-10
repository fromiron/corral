#!/usr/bin/env python3
"""Validate a motion inventory and enforce project safety gates."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, NoReturn

# Keep UTF-8 output stable on Windows consoles with legacy code pages.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

DECISIONS = {"keep", "reduce", "replace", "remove"}
RETAINED = {"keep", "reduce"}
EVIDENCE_STATES = {"observed", "measured", "inferred", "unknown"}
VERIFIED = {"observed", "measured"}
ANCHORED_EDGES = {"top", "bottom", "left", "right"}
# Words that explicitly name scroll hijacking. A retained pattern whose trigger
# or purpose uses one fails unless hijacks_scroll is false.
SCROLL_HIJACK_TERMS = {
    "scroll-jacking",
    "scroll jacking",
    "scrolljacking",
    "scroll-hijacking",
    "scroll hijacking",
    "scrollhijacking",
    "forced slide scroll",
    "스크롤 하이재킹",
    "스크롤하이재킹",
    "스크롤 재킹",
    "스크롤재킹",
    "スクロールジャック",
    "スクロールハイジャック",
}
# Words that suggest, without naming, a pattern that may take over scrolling.
# Matching is best effort and only warns.
SCROLL_TAKEOVER_TERMS = {
    "full-screen slide",
    "fullpage",
    "강제 스크롤",
    "強制スクロール",
}
# Inputs that a scroll-hijacking pattern usually takes over.
SCROLL_INPUT_TERMS = {
    "scroll",
    "wheel",
    "swipe",
    "스크롤",
    "휠",
    "스와이프",
    "スクロール",
    "ホイール",
    "スワイプ",
}
# Optional WCAG 2.2.2 Pause, Stop, Hide fields: three applicability conditions
# and the mechanism that satisfies the criterion.
AUTOPLAY_CONDITIONS = (
    "starts_automatically",
    "lasts_more_than_five_seconds",
    "parallel_with_other_content",
)
AUTOPLAY_MECHANISM = "pause_stop_or_hide"
NOTE = (
    "This validates the declared inventory. It does not run the artifact. It checks "
    "WCAG 2.2.2 pause, stop, or hide only through the starts_automatically, "
    "lasts_more_than_five_seconds, parallel_with_other_content, and "
    "pause_stop_or_hide fields that a pattern declares, and it does not check "
    "flashing (WCAG 2.3.1), which needs a flash analysis of the rendered content."
)
# Values that hold a place instead of describing reduced-motion behavior.
PLACEHOLDERS = {
    "unknown",
    "tbd",
    "tba",
    "todo",
    "to do",
    "to be determined",
    "n/a",
    "na",
    "?",
    "-",
    "미정",
    "모름",
    "알 수 없음",
    "未定",
    "不明",
}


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


def placeholder(value: str) -> bool:
    return value.strip().rstrip(".。").strip().casefold() in PLACEHOLDERS


def validate(data: dict[str, Any]) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    hard_failures: list[str] = []

    if not nonempty(data.get("artifact")):
        errors.append("artifact must be a non-empty string")

    patterns = data.get("patterns")
    if not isinstance(patterns, list):
        errors.append("patterns must be an array")
        patterns = []

    if not patterns:
        warnings.append(
            "patterns is empty; if the artifact has no motion, state in the report "
            "that it is static, so an empty inventory is not read as an unreviewed one"
        )

    ids: set[str] = set()
    counts = {decision: 0 for decision in sorted(DECISIONS)}
    unverified: list[str] = []

    for index, item in enumerate(patterns):
        prefix = f"patterns[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{prefix} must be an object")
            continue

        pattern_id = item.get("id")
        if not nonempty(pattern_id):
            errors.append(f"{prefix}.id must be a non-empty string")
        elif pattern_id in ids:
            errors.append(f"duplicate pattern id: {pattern_id}")
        else:
            ids.add(pattern_id)

        for field in ("trigger", "purpose"):
            if not nonempty(item.get(field)):
                errors.append(f"{prefix}.{field} must be a non-empty string")

        essential = item.get("essential")
        information = item.get("information_conveyed")
        static_equivalent = item.get("static_equivalent")
        for field, value in (
            ("essential", essential),
            ("information_conveyed", information),
            ("static_equivalent", static_equivalent),
        ):
            if not isinstance(value, bool):
                errors.append(f"{prefix}.{field} must be boolean")

        decision = item.get("decision")
        if not member(decision, DECISIONS):
            errors.append(f"{prefix}.decision must be one of {sorted(DECISIONS)}")
            decision = None
        else:
            counts[decision] += 1

        reduced = item.get("reduced_motion_behavior")
        if not isinstance(reduced, str):
            errors.append(f"{prefix}.reduced_motion_behavior must be a string")
            reduced = ""

        reason = item.get("essential_reason")
        if "essential_reason" in item and not isinstance(reason, str):
            errors.append(f"{prefix}.essential_reason must be a string")

        hijacks = item.get("hijacks_scroll")
        if "hijacks_scroll" in item and not isinstance(hijacks, bool):
            errors.append(f"{prefix}.hijacks_scroll must be boolean")

        for field in (*AUTOPLAY_CONDITIONS, AUTOPLAY_MECHANISM):
            if field in item and not isinstance(item[field], bool):
                errors.append(f"{prefix}.{field} must be boolean")

        evidence_state = item.get("evidence_state")
        if "evidence_state" in item and not member(evidence_state, EVIDENCE_STATES):
            errors.append(
                f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)}"
            )
        if not isinstance(evidence_state, str):
            evidence_state = None

        if "anchored_edge" in item and not member(item.get("anchored_edge"), ANCHORED_EDGES):
            errors.append(f"{prefix}.anchored_edge must be one of {sorted(ANCHORED_EDGES)}")
        if "protected_control" in item and not nonempty(item.get("protected_control")):
            errors.append(f"{prefix}.protected_control must be a non-empty string")
        if ("anchored_edge" in item) != ("protected_control" in item):
            warnings.append(
                f"{prefix}: record both anchored_edge and the protected_control it keeps still"
            )

        purpose = str(item.get("purpose", "")).casefold()
        trigger = str(item.get("trigger", "")).casefold()
        combined = f"{trigger} {purpose}"
        retained = decision in RETAINED
        hijack_undeclared = False
        autoplay_undeclared = False

        if essential is True and any(word in purpose for word in ("decorative", "premium", "alive")):
            warnings.append(f"{prefix}: essential is inconsistent with a decorative purpose")

        if information is True and static_equivalent is False:
            if essential is not True:
                hard_failures.append(
                    f"{prefix}: information is conveyed only through motion"
                )
            elif not nonempty(reason):
                hard_failures.append(
                    f"{prefix}: essential motion has no static equivalent and no "
                    "essential_reason explaining why the motion itself is the information"
                )

        reduced_missing = not reduced.strip()
        if retained and not reduced_missing and placeholder(reduced):
            reduced_missing = True
            errors.append(
                f"{prefix}.reduced_motion_behavior {reduced.strip()!r} is a placeholder; "
                "describe the behavior the pattern should have with reduced motion and "
                "list what is not yet known in the top-level unknowns"
            )
        elif retained and reduced_missing and essential is True:
            errors.append(
                f"{prefix}.reduced_motion_behavior must state what the essential motion "
                "does when reduced motion is requested, even when it stays unchanged"
            )

        if retained and essential is False and reduced_missing:
            hard_failures.append(
                f"{prefix}: retained nonessential motion has no reduced-motion behavior"
            )

        if hijacks is True and retained:
            hard_failures.append(
                f"{prefix}: scroll hijacking is retained without replacement"
            )
        elif hijacks is None and retained:
            # Absent counts as unknown, so a possible hijack holds readiness.
            hijack_undeclared = any(
                term in combined
                for term in SCROLL_HIJACK_TERMS | SCROLL_TAKEOVER_TERMS | SCROLL_INPUT_TERMS
            )
            if any(term in combined for term in SCROLL_HIJACK_TERMS):
                hard_failures.append(
                    f"{prefix}: trigger or purpose names scroll hijacking and the pattern "
                    "is retained without replacement; replace or remove it, or set "
                    "hijacks_scroll to false if it does not take over scrolling"
                )
            elif any(term in combined for term in SCROLL_TAKEOVER_TERMS):
                warnings.append(
                    f"{prefix}: trigger or purpose suggests the pattern may take over "
                    "scrolling; set hijacks_scroll so the scroll-hijacking gate can be "
                    "checked (keyword detection is best effort)"
                )
            elif any(term in combined for term in SCROLL_INPUT_TERMS):
                warnings.append(
                    f"{prefix}: a retained scroll-, wheel-, or swipe-driven pattern "
                    "does not declare hijacks_scroll; set it so the scroll-hijacking "
                    "gate can be checked"
                )

        if decision == "remove" and information is True and static_equivalent is False:
            hard_failures.append(
                f"{prefix}: removal would also remove information"
            )

        # WCAG 2.2.2 applies to retained motion that starts automatically, lasts
        # more than five seconds, and runs in parallel with other content,
        # unless the movement is essential. Absent fields count as unknown.
        autoplay_fields = (*AUTOPLAY_CONDITIONS, AUTOPLAY_MECHANISM)
        conditions = [item.get(field) for field in AUTOPLAY_CONDITIONS]
        mechanism = item.get(AUTOPLAY_MECHANISM)
        autoplay_open = (
            retained
            and any(field in item for field in autoplay_fields)
            and not (essential is True and nonempty(reason))
            and mechanism is not True
            and not any(value is False for value in conditions)
        )
        if autoplay_open:
            if all(value is True for value in conditions) and mechanism is False:
                hard_failures.append(
                    f"{prefix}: motion that starts automatically, lasts more than five "
                    "seconds, and runs in parallel with other content has no way to "
                    "pause, stop, or hide it (WCAG 2.2.2)"
                )
            else:
                autoplay_undeclared = True
                missing = [
                    field
                    for field in autoplay_fields
                    if not isinstance(item.get(field), bool)
                ]
                warnings.append(
                    f"{prefix}: the WCAG 2.2.2 pause, stop, or hide gate cannot be "
                    f"checked; declare {', '.join(missing)}"
                )

        if retained and (
            evidence_state not in VERIFIED or hijack_undeclared or autoplay_undeclared
        ):
            unverified.append(pattern_id if nonempty(pattern_id) else prefix)

    unknowns = data.get("unknowns", [])
    if not isinstance(unknowns, list) or any(not isinstance(x, str) for x in unknowns):
        errors.append("unknowns must be an array of strings")

    valid = not errors and not hard_failures
    return {
        "valid": valid,
        "errors": errors,
        "warnings": warnings,
        "hard_failures": hard_failures,
        "pattern_count": len(patterns),
        "decision_counts": counts,
        "motion_gates_ready": valid and bool(patterns) and not unverified,
        "unverified_patterns": unverified,
        "note": NOTE,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Validate a motion inventory. Exits 0 when the inventory has no error "
            "and no hard failure, 1 when a hard failure remains, and 2 when the "
            "inventory is invalid or cannot be read. motion_gates_ready does not "
            "change the exit code."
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
    if result["errors"]:
        return 2
    return 1 if result["hard_failures"] else 0


if __name__ == "__main__":
    raise SystemExit(main())

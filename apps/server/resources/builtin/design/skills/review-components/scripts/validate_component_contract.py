#!/usr/bin/env python3
"""Validate a reusable UI component contract report."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any, NoReturn

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

EVIDENCE_STATES = {"observed", "measured", "inferred", "unknown"}
CHECK_STATUSES = {"pass", "fail", "unknown", "not-applicable"}
PARITY_STATUSES = {"aligned", "drift", "unknown", "not-inspected"}
REQUIREMENTS = {"required", "optional", "conditional"}
SOURCE_SURFACES = {"design", "documentation", "code", "live", "split"}
OWNED_SURFACES = {"design", "documentation", "code", "live"}
# A pass on runtime behavior needs evidence of the behavior itself. Check and
# state names are free text, so these words are matched on a best-effort basis
# after case, hyphens, and underscores are normalized. A term matches only as a
# whole word, with a common ending such as -s, -ed, -ing, or -ment, so
# "promotion" does not match "motion". Prefixed and abbreviated forms that
# whole-word matching would miss are listed as their own terms. Every
# responsive_behavior record is treated as a reflow check without matching.
# The words are English only; `check_type` classifies a name in any language.
# An `accessibility` name they do not match may still name a runtime check in
# another language or by its WCAG number, so an inferred pass there needs it.
RUNTIME_TERMS = (
    "keyboard",
    "focus",
    "refocus",
    "autofocus",
    "tab order",
    "tabbing",
    "reading order",
    "escape",
    "esc",
    "reflow",
    "zoom",
    "resize",
    "text spacing",
    "motion",
    "screen reader",
    "voiceover",
    "nvda",
    "jaws",
    "talkback",
    "assistive",
    "status",
    "live region",
    "announce",
)
ANCHOR_TERMS = ("anchor stability", "control anchor")
WORD_ENDINGS = r"(?:s|es|d|ed|ing|able|ment|ments)?"
OBSERVED_OR_MEASURED = {"observed", "measured"}
CHECK_TYPES = {"runtime", "static", "control-anchor-stability"}


def term_pattern(terms: tuple[str, ...]) -> re.Pattern[str]:
    """Match any term as a whole word, allowing a common English ending."""
    forms = []
    for term in terms:
        if term.endswith("e"):
            # resize -> resizes, resized, resizing; announce -> announcement
            forms.append(f"{re.escape(term[:-1])}(?:e{WORD_ENDINGS}|ing)")
        else:
            forms.append(f"{re.escape(term)}{WORD_ENDINGS}")
    return re.compile(r"\b(?:" + "|".join(forms) + r")\b")


RUNTIME_PATTERN = term_pattern(RUNTIME_TERMS)
ANCHOR_PATTERN = term_pattern(ANCHOR_TERMS)


def die(message: str) -> NoReturn:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(2)


def load(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        die(f"file not found: {path}")
    except json.JSONDecodeError as exc:
        die(f"invalid JSON at line {exc.lineno}, column {exc.colno}: {exc.msg}")
    if not isinstance(value, dict):
        die("top-level JSON value must be an object")
    return value


def nonempty_string(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def string_list(value: Any) -> bool:
    return isinstance(value, list) and all(nonempty_string(item) for item in value)


def member(value: Any, allowed: set[str]) -> bool:
    """Membership that reports a list or object as invalid instead of raising."""
    return isinstance(value, str) and value in allowed


def require_object(
    data: dict[str, Any],
    field: str,
    required_strings: tuple[str, ...],
    errors: list[str],
) -> dict[str, Any]:
    value = data.get(field)
    if not isinstance(value, dict):
        errors.append(f"{field} must be an object")
        return {}
    for key in required_strings:
        if not nonempty_string(value.get(key)):
            errors.append(f"{field}.{key} must be a non-empty string")
    return value


def validate_records(
    data: dict[str, Any],
    field: str,
    required_fields: tuple[str, ...],
    errors: list[str],
    minimum: int = 0,
) -> list[dict[str, Any]]:
    value = data.get(field)
    if not isinstance(value, list) or len(value) < minimum:
        errors.append(f"{field} must be an array with at least {minimum} item(s)")
        return []
    records: list[dict[str, Any]] = []
    for index, item in enumerate(value):
        prefix = f"{field}[{index}]"
        if not isinstance(item, dict):
            errors.append(f"{prefix} must be an object")
            continue
        records.append(item)
        for key in required_fields:
            if key not in item:
                errors.append(f"{prefix}.{key} is required")
    return records


def validate_status_record(
    prefix: str,
    item: dict[str, Any],
    errors: list[str],
) -> None:
    if not isinstance(item.get("required"), bool):
        errors.append(f"{prefix}.required must be boolean")
    if not member(item.get("status"), CHECK_STATUSES):
        errors.append(f"{prefix}.status must be one of {sorted(CHECK_STATUSES)}")
    if not member(item.get("evidence_state"), EVIDENCE_STATES):
        errors.append(
            f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)}"
        )


def check_kind(label: Any) -> str | None:
    """Classify a check or state name as anchor, runtime, or neither."""
    if not isinstance(label, str):
        return None
    text = " ".join(label.casefold().replace("-", " ").replace("_", " ").split())
    if ANCHOR_PATTERN.search(text):
        return "anchor"
    if RUNTIME_PATTERN.search(text):
        return "runtime"
    return None


def record_kind(item: dict[str, Any], label: Any, any_name: bool = False) -> str | None:
    """Classify a record by its name and its optional check_type; the stricter one wins.

    A name without a recognized word is `unclassified` until check_type is
    declared: always with `any_name`, otherwise only when it has no letters or
    letters outside ASCII. ASCII letters do not show that a name is English, so
    the second form misses names such as "Clavier".
    """
    named = check_kind(label)
    declared = item.get("check_type")
    if named == "anchor" or declared == "control-anchor-stability":
        return "anchor"
    if named == "runtime" or declared == "runtime":
        return "runtime"
    if declared == "static" or not isinstance(label, str):
        return None
    if any_name:
        return "unclassified"
    letters = [character for character in label if character.isalpha()]
    return None if letters and all(letter.isascii() for letter in letters) else "unclassified"


def validate_check_type(prefix: str, item: dict[str, Any], errors: list[str]) -> None:
    if "check_type" in item and not member(item["check_type"], CHECK_TYPES):
        errors.append(f"{prefix}.check_type must be one of {sorted(CHECK_TYPES)} when present")


def hold_unclassified(
    prefix: str,
    blocker: str,
    item: dict[str, Any],
    kind: str | None,
    blockers: list[str],
    warnings: list[str],
) -> None:
    """Hold readiness for an inferred pass whose behavior cannot be classified."""
    if (
        kind == "unclassified"
        and item.get("status") == "pass"
        and item.get("evidence_state") == "inferred"
    ):
        blockers.append(f"{blocker}:unclassified")
        warnings.append(
            f"{prefix}: a pass on inferred evidence has a name without a recognized "
            "runtime word; declare check_type as runtime, static, or "
            "control-anchor-stability"
        )


def validate_pass_evidence(
    prefix: str,
    item: dict[str, Any],
    kind: str | None,
    errors: list[str],
) -> None:
    """Apply the shared pass rule to one check record."""
    if item.get("status") != "pass":
        return
    evidence_state = item.get("evidence_state")
    if isinstance(evidence_state, (list, dict)):
        # A list or object is already reported as an invalid evidence_state.
        return
    if evidence_state == "unknown":
        errors.append(
            f"{prefix}: a passing check cannot rest on unknown evidence; "
            "record the status as unknown"
        )
    elif kind == "anchor" and evidence_state != "measured":
        errors.append(
            f"{prefix}: a passing control anchor stability check requires measured "
            "evidence; read the control's coordinates at runtime or record the "
            "status as unknown"
        )
    elif kind == "runtime" and evidence_state not in OBSERVED_OR_MEASURED:
        errors.append(
            f"{prefix}: a passing runtime-behavior check needs observed or measured "
            f"evidence, not {evidence_state}; run the behavior or record the status "
            "as unknown"
        )


def validate_source_of_truth(
    source: dict[str, Any],
    errors: list[str],
    warnings: list[str],
) -> None:
    if not member(source.get("surface"), SOURCE_SURFACES):
        errors.append("source_of_truth.surface is invalid")
    for key in ("deprecation_path", "review_trigger"):
        if key in source and not nonempty_string(source[key]):
            errors.append(f"source_of_truth.{key} must be a non-empty string when present")
    surfaces = source.get("authoritative_surfaces")
    if "authoritative_surfaces" in source:
        if not isinstance(surfaces, list):
            errors.append("source_of_truth.authoritative_surfaces must be an array")
            surfaces = []
        dimensions: set[str] = set()
        for index, item in enumerate(surfaces):
            prefix = f"source_of_truth.authoritative_surfaces[{index}]"
            if not isinstance(item, dict):
                errors.append(f"{prefix} must be an object")
                continue
            for key in ("dimension", "location", "owner"):
                if not nonempty_string(item.get(key)):
                    errors.append(f"{prefix}.{key} must be a non-empty string")
            if not member(item.get("surface"), OWNED_SURFACES):
                errors.append(f"{prefix}.surface must be one of {sorted(OWNED_SURFACES)}")
            dimension = item.get("dimension")
            if nonempty_string(dimension):
                if dimension in dimensions:
                    errors.append(f"{prefix}.dimension duplicates {dimension!r}")
                dimensions.add(dimension)
    if source.get("surface") == "split" and not surfaces:
        warnings.append(
            "source_of_truth.surface is split; name the surface that owns each "
            "dimension in source_of_truth.authoritative_surfaces"
        )


def validate(data: dict[str, Any]) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []
    blockers: list[str] = []

    for field in ("component", "purpose", "primary_user_task"):
        if not nonempty_string(data.get(field)):
            errors.append(f"{field} must be a non-empty string")

    source = require_object(
        data,
        "source_of_truth",
        ("location", "owner", "change_process"),
        errors,
    )
    if source:
        validate_source_of_truth(source, errors, warnings)

    evidence = validate_records(
        data,
        "evidence",
        ("surface", "location", "evidence_state", "notes"),
        errors,
    )
    for index, item in enumerate(evidence):
        prefix = f"evidence[{index}]"
        if not nonempty_string(item.get("location")):
            errors.append(f"{prefix}.location must be a non-empty string")
        if not member(item.get("evidence_state"), EVIDENCE_STATES):
            errors.append(
                f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)}"
            )

    anatomy = validate_records(
        data,
        "anatomy",
        ("name", "requirement", "role", "evidence_state"),
        errors,
        minimum=1,
    )
    required_parts = 0
    anatomy_names: set[str] = set()
    for index, item in enumerate(anatomy):
        prefix = f"anatomy[{index}]"
        name = item.get("name")
        if not nonempty_string(name):
            errors.append(f"{prefix}.name must be a non-empty string")
        elif name in anatomy_names:
            errors.append(f"{prefix}.name duplicates {name!r}")
        else:
            anatomy_names.add(name)
        if not member(item.get("requirement"), REQUIREMENTS):
            errors.append(f"{prefix}.requirement must be one of {sorted(REQUIREMENTS)}")
        elif item.get("requirement") == "required":
            required_parts += 1
        if not nonempty_string(item.get("role")):
            errors.append(f"{prefix}.role must be a non-empty string")
        if not member(item.get("evidence_state"), EVIDENCE_STATES):
            errors.append(
                f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)}"
            )
    if anatomy and required_parts == 0:
        warnings.append("anatomy has no part declared as required")

    variants = validate_records(
        data,
        "variants",
        ("name", "purpose", "required", "status", "evidence_state"),
        errors,
    )
    for index, item in enumerate(variants):
        prefix = f"variants[{index}]"
        if not nonempty_string(item.get("name")):
            errors.append(f"{prefix}.name must be a non-empty string")
        if not nonempty_string(item.get("purpose")):
            errors.append(f"{prefix}.purpose must be a non-empty string")
        validate_status_record(prefix, item, errors)
        validate_pass_evidence(prefix, item, None, errors)
        if (
            item.get("required") is True
            and member(item.get("status"), {"fail", "unknown"})
        ):
            blockers.append(f"variant:{item.get('name')}:{item.get('status')}")

    states = validate_records(
        data,
        "states",
        (
            "name",
            "applicable",
            "status",
            "visual",
            "behavior",
            "accessibility",
            "evidence_state",
        ),
        errors,
        minimum=1,
    )
    state_names: set[str] = set()
    for index, item in enumerate(states):
        prefix = f"states[{index}]"
        name = item.get("name")
        if not nonempty_string(name):
            errors.append(f"{prefix}.name must be a non-empty string")
        elif name in state_names:
            errors.append(f"{prefix}.name duplicates {name!r}")
        else:
            state_names.add(name)
        if not isinstance(item.get("applicable"), bool):
            errors.append(f"{prefix}.applicable must be boolean")
        if not member(item.get("status"), CHECK_STATUSES):
            errors.append(f"{prefix}.status must be one of {sorted(CHECK_STATUSES)}")
        if not member(item.get("evidence_state"), EVIDENCE_STATES):
            errors.append(
                f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)}"
            )
        validate_check_type(prefix, item, errors)
        kind = record_kind(item, name)
        validate_pass_evidence(prefix, item, kind, errors)
        hold_unclassified(prefix, f"state:{name}", item, kind, blockers, warnings)
        if item.get("applicable") is True:
            if item.get("status") == "not-applicable":
                errors.append(f"{prefix} is applicable but status is not-applicable")
            elif member(item.get("status"), {"fail", "unknown"}):
                blockers.append(f"state:{name}:{item.get('status')}")
        elif item.get("applicable") is False and item.get("status") != "not-applicable":
            errors.append(f"{prefix} is not applicable but status is not not-applicable")

    for field, required_fields in (
        (
            "responsive_behavior",
            (
                "condition",
                "change",
                "preserved_information",
                "required",
                "status",
                "evidence_state",
            ),
        ),
        (
            "content_rules",
            ("rule", "reason", "required", "status", "evidence_state"),
        ),
        (
            "accessibility",
            ("check", "required", "status", "evidence_state", "evidence"),
        ),
    ):
        minimum = 1 if field == "accessibility" else 0
        records = validate_records(data, field, required_fields, errors, minimum=minimum)
        for index, item in enumerate(records):
            prefix = f"{field}[{index}]"
            validate_status_record(prefix, item, errors)
            name_field = required_fields[0]
            if name_field in item and not nonempty_string(item[name_field]):
                errors.append(f"{prefix}.{name_field} must be a non-empty string")
            label = (
                item.get("check")
                or item.get("condition")
                or item.get("rule")
                or str(index)
            )
            if field == "responsive_behavior":
                validate_check_type(prefix, item, errors)
                kind = "anchor" if record_kind(item, label) == "anchor" else "runtime"
            elif field == "accessibility":
                validate_check_type(prefix, item, errors)
                kind = record_kind(item, item.get("check"), any_name=True)
            else:
                kind = None
            validate_pass_evidence(prefix, item, kind, errors)
            hold_unclassified(prefix, f"{field}:{label}", item, kind, blockers, warnings)
            if item.get("required") is True and member(item.get("status"), {"fail", "unknown"}):
                blockers.append(f"{field}:{label}:{item.get('status')}")

    mappings = validate_records(
        data,
        "token_mappings",
        ("role", "token", "surface", "evidence_state"),
        errors,
    )
    for index, item in enumerate(mappings):
        prefix = f"token_mappings[{index}]"
        for key in ("role", "token"):
            if not nonempty_string(item.get(key)):
                errors.append(f"{prefix}.{key} must be a non-empty string")
        if not member(item.get("evidence_state"), EVIDENCE_STATES):
            errors.append(
                f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)}"
            )

    parity = validate_records(
        data,
        "parity",
        ("surface", "required", "status", "evidence"),
        errors,
        minimum=1,
    )
    parity_surfaces: set[str] = set()
    for index, item in enumerate(parity):
        prefix = f"parity[{index}]"
        surface = item.get("surface")
        if not member(surface, OWNED_SURFACES):
            errors.append(f"{prefix}.surface is invalid")
        elif surface in parity_surfaces:
            errors.append(f"{prefix}.surface duplicates {surface!r}")
        else:
            parity_surfaces.add(surface)
        if not isinstance(item.get("required"), bool):
            errors.append(f"{prefix}.required must be boolean")
        if not member(item.get("status"), PARITY_STATUSES):
            errors.append(f"{prefix}.status must be one of {sorted(PARITY_STATUSES)}")
        if item.get("required") is True and member(
            item.get("status"), {"drift", "unknown", "not-inspected"}
        ):
            blockers.append(f"parity:{surface}:{item.get('status')}")
        # evidence_state is optional on parity records; absent counts as unknown.
        evidence_state = item.get("evidence_state")
        if "evidence_state" in item and not member(evidence_state, EVIDENCE_STATES):
            errors.append(
                f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)} "
                "when present"
            )
        elif item.get("status") == "aligned":
            if evidence_state == "unknown":
                errors.append(
                    f"{prefix}: an aligned surface cannot rest on unknown evidence; "
                    "record the status as unknown"
                )
            elif "evidence_state" not in item and item.get("required") is True:
                blockers.append(f"parity:{surface}:evidence-unknown")
                warnings.append(
                    f"{prefix}: a required aligned surface has no evidence_state, which "
                    "counts as unknown; record how the alignment was checked"
                )

    exceptions = validate_records(
        data,
        "exceptions",
        (
            "decision",
            "reason",
            "identity_or_task_value",
            "owner",
            "review_trigger",
            "status",
            "evidence_state",
        ),
        errors,
    )
    for index, item in enumerate(exceptions):
        prefix = f"exceptions[{index}]"
        if not member(item.get("evidence_state"), EVIDENCE_STATES):
            errors.append(
                f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)}"
            )

    findings = validate_records(
        data,
        "findings",
        (
            "severity",
            "location",
            "problem",
            "impact",
            "smallest_change",
            "verification",
            "owner",
            "evidence_state",
            "confidence",
        ),
        errors,
    )
    for index, item in enumerate(findings):
        prefix = f"findings[{index}]"
        if not member(item.get("severity"), {"high", "medium", "low"}):
            errors.append(f"{prefix}.severity must be high, medium, or low")
        if not member(item.get("evidence_state"), EVIDENCE_STATES):
            errors.append(
                f"{prefix}.evidence_state must be one of {sorted(EVIDENCE_STATES)}"
            )
        if not member(item.get("confidence"), {"high", "medium", "low"}):
            errors.append(f"{prefix}.confidence must be high, medium, or low")

    for field in ("accepted_risks", "unknowns"):
        if not string_list(data.get(field)):
            errors.append(f"{field} must be an array of non-empty strings")

    return {
        "valid": not errors,
        "errors": errors,
        "warnings": warnings,
        "mechanical_release_ready": not errors and not blockers,
        "blockers": blockers,
        "accepted_risks": data.get("accepted_risks", []),
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Validate a leeskills component contract audit JSON file. Exits 0 "
            "when the report is valid with no blocker, 1 when a blocker remains, "
            "and 2 when the report is invalid or unreadable."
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
    if not result["valid"]:
        return 2
    return 1 if result["blockers"] else 0


if __name__ == "__main__":
    raise SystemExit(main())

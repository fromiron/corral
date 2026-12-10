#!/usr/bin/env python3
"""Validate a grounded content inventory without external dependencies."""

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

STATUSES = {"verified", "inferred", "placeholder", "prohibited"}
CONFIDENCE = {"high", "medium", "low"}
# The six groups named in SKILL.md. A group says what content is about; the
# fact's status says whether it may be published.
GROUPS = ("identity", "offer", "task_support", "proof", "constraints", "actions")
# Statuses each group may hold. Placeholders stay in allowed_placeholders.
# Only constraints may carry prohibited facts, so material that must not be
# said stays attached to the content it limits.
GROUP_STATUSES = {
    group: {"verified", "inferred"} for group in GROUPS
}
GROUP_STATUSES["constraints"] = {"verified", "inferred", "prohibited"}
AS_OF_RE = re.compile(r"[0-9]{4}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12][0-9]|3[01]))?)?")


def die(message: str) -> NoReturn:
    print(f"error: {message}", file=sys.stderr)
    raise SystemExit(2)


def one_of(value: Any, choices: set[str]) -> bool:
    """Membership that reports a list or object as invalid instead of crashing."""
    return isinstance(value, str) and value in choices


def read_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        die(f"file not found: {path}")
    except json.JSONDecodeError as exc:
        die(f"invalid JSON at line {exc.lineno}, column {exc.colno}: {exc.msg}")
    if not isinstance(data, dict):
        die("top-level value must be an object")
    return data


def validate(data: dict[str, Any]) -> dict[str, Any]:
    errors: list[str] = []
    warnings: list[str] = []

    context = data.get("context")
    if not isinstance(context, dict):
        errors.append("context must be an object")
    else:
        for field in ("artifact_type", "primary_user", "primary_task", "success_condition"):
            value = context.get(field)
            if not isinstance(value, str) or not value.strip():
                errors.append(f"context.{field} must be a non-empty string")

    facts = data.get("facts")
    if not isinstance(facts, list):
        errors.append("facts must be an array")
        facts = []

    ids: set[str] = set()
    counts = {status: 0 for status in sorted(STATUSES)}
    for index, fact in enumerate(facts):
        prefix = f"facts[{index}]"
        if not isinstance(fact, dict):
            errors.append(f"{prefix} must be an object")
            continue

        fact_id = fact.get("id")
        if not isinstance(fact_id, str) or not fact_id.strip():
            errors.append(f"{prefix}.id must be a non-empty string")
        elif fact_id in ids:
            errors.append(f"duplicate fact id: {fact_id}")
        else:
            ids.add(fact_id)

        claim = fact.get("claim")
        if not isinstance(claim, str) or not claim.strip():
            errors.append(f"{prefix}.claim must be a non-empty string")

        status = fact.get("status")
        if not one_of(status, STATUSES):
            errors.append(f"{prefix}.status must be one of {sorted(STATUSES)}")
            continue
        counts[status] += 1

        sources = fact.get("sources")
        if not isinstance(sources, list) or any(not isinstance(x, str) for x in sources):
            errors.append(f"{prefix}.sources must be an array of strings")
            sources = []

        rationale = fact.get("rationale")
        if status == "verified" and not any(source.strip() for source in sources):
            errors.append(f"{prefix}: verified claims require at least one source")
        if status == "inferred":
            if not any(source.strip() for source in sources):
                errors.append(f"{prefix}: inferred claims require supporting sources")
            if not isinstance(rationale, str) or not rationale.strip():
                errors.append(f"{prefix}: inferred claims require a rationale")
        if status in {"placeholder", "prohibited"} and not rationale:
            warnings.append(f"{prefix}: add a rationale for the {status} status")

        confidence = fact.get("confidence")
        if not one_of(confidence, CONFIDENCE):
            errors.append(f"{prefix}.confidence must be one of {sorted(CONFIDENCE)}")

        for field in ("owner", "replacement"):
            value = fact.get(field)
            if value is not None and (not isinstance(value, str) or not value.strip()):
                errors.append(f"{prefix}.{field} must be a non-empty string or null")
        as_of = fact.get("as_of")
        if as_of is not None and (
            not isinstance(as_of, str) or not AS_OF_RE.fullmatch(as_of)
        ):
            errors.append(f"{prefix}.as_of must be YYYY, YYYY-MM, YYYY-MM-DD, or null")
        if status == "placeholder" and not fact.get("replacement"):
            warnings.append(
                f"{prefix}: add a replacement stating what replaces the placeholder "
                "and who supplies it"
            )

    fact_status_by_id = {
        fact.get("id"): fact.get("status")
        for fact in facts
        if isinstance(fact, dict) and isinstance(fact.get("id"), str)
    }

    content_groups = data.get("content_groups")
    if not isinstance(content_groups, dict):
        errors.append("content_groups must be an object")
    else:
        for group, fact_ids in content_groups.items():
            if group not in GROUP_STATUSES:
                errors.append(
                    f"content_groups.{group} is not a content group; use {list(GROUPS)}"
                )
                continue
            if not isinstance(fact_ids, list) or any(
                not isinstance(item, str) or not item.strip() for item in fact_ids
            ):
                errors.append(f"content_groups.{group} must be an array of fact IDs")
                continue
            unknown_ids = sorted(set(fact_ids) - ids)
            if unknown_ids:
                errors.append(
                    f"content_groups.{group} references unknown fact IDs: {', '.join(unknown_ids)}"
                )
            allowed = GROUP_STATUSES[group]
            for fact_id in fact_ids:
                status = fact_status_by_id.get(fact_id)
                if fact_id in ids and not one_of(status, allowed):
                    errors.append(
                        f"content_groups.{group} contains {fact_id!r} with status "
                        f"{status!r}; expected one of {sorted(allowed)}"
                    )

    contradictions = data.get("contradictions")
    if not isinstance(contradictions, list):
        errors.append("contradictions must be an array")
        contradictions = []
    safe_claims = data.get("safe_claims")
    safe_ids = (
        {x for x in safe_claims if isinstance(x, str)}
        if isinstance(safe_claims, list)
        else set()
    )
    for index, item in enumerate(contradictions):
        prefix = f"contradictions[{index}]"
        if isinstance(item, str):
            if not item.strip():
                errors.append(f"{prefix} must be a non-empty string or an object")
            continue
        if not isinstance(item, dict):
            errors.append(f"{prefix} must be a non-empty string or an object")
            continue
        summary = item.get("summary")
        if not isinstance(summary, str) or not summary.strip():
            errors.append(f"{prefix}.summary must be a non-empty string")
        linked = item.get("facts")
        if not isinstance(linked, list) or any(
            not isinstance(x, str) or not x.strip() for x in linked
        ):
            errors.append(f"{prefix}.facts must be an array of fact IDs")
        else:
            if len(set(linked)) < 2 or len(set(linked)) != len(linked):
                errors.append(f"{prefix}.facts must name at least two different facts once each")
            unknown_ids = sorted(set(linked) - ids)
            if unknown_ids:
                errors.append(
                    f"{prefix}.facts references unknown fact IDs: {', '.join(unknown_ids)}"
                )
            # A listed contradiction is open; its facts are not yet safe.
            contested = sorted(set(linked) & safe_ids)
            if contested:
                warnings.append(
                    f"{prefix} is unresolved, but safe_claims lists "
                    f"{', '.join(contested)}; keep contradicted facts out of "
                    "safe_claims until the conflict is resolved"
                )
        resolution = item.get("resolution")
        if resolution is not None and (
            not isinstance(resolution, str) or not resolution.strip()
        ):
            errors.append(f"{prefix}.resolution must be a non-empty string or null")

    for field in (
        "missing",
        "prohibited_generation",
        "questions",
    ):
        value = data.get(field)
        if not isinstance(value, list) or any(
            not isinstance(x, str) or not x.strip() for x in value
        ):
            errors.append(f"{field} must be an array of non-empty strings")
    for field, allowed_statuses in (
        ("safe_claims", {"verified", "inferred"}),
        ("allowed_placeholders", {"placeholder"}),
    ):
        value = data.get(field)
        if not isinstance(value, list) or any(
            not isinstance(x, str) or not x.strip() for x in value
        ):
            errors.append(f"{field} must be an array of fact IDs")
            continue
        for fact_id in value:
            status = fact_status_by_id.get(fact_id)
            if not one_of(status, allowed_statuses):
                errors.append(
                    f"{field} contains {fact_id!r} with status {status!r}; "
                    f"expected one of {sorted(allowed_statuses)}"
                )

    return {
        "valid": not errors,
        "errors": errors,
        "warnings": warnings,
        "fact_count": len(facts),
        "status_counts": counts,
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Validate a grounded content inventory.")
    parser.add_argument("input", type=Path, help="Path to inventory JSON")
    parser.add_argument("--output", type=Path, help="Optional JSON result path")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    result = validate(read_json(args.input))
    rendered = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(rendered, encoding="utf-8")
    else:
        sys.stdout.write(rendered)
    return 0 if result["valid"] else 1


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Group supplied call records by definition and action without inspecting source or behavior."""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from pathlib import Path
from typing import Any


LOCATION = ("definition_id", "call_site_id", "screen_id", "action")


def identifier(value: Any, path: str) -> str:
    if not isinstance(value, str) or not value.strip() or value != value.strip():
        raise ValueError(f"{path} must be a non-empty string without surrounding whitespace")
    return value


def check_fields(value: Any, allowed: set[str], path: str) -> None:
    if not isinstance(value, dict):
        raise ValueError(f"{path} must be an object")
    extra = value.keys() - allowed
    if extra:
        raise ValueError(f"{path} has unexpected fields: {', '.join(sorted(extra))}")


def group_inventory(data: Any) -> dict[str, Any]:
    check_fields(data, {"revision", "calls"}, "inventory")
    revision = identifier(data.get("revision"), "revision")
    if not isinstance(data.get("calls"), list):
        raise ValueError("calls must be an array")

    known = {key: set() for key in ("definition_id", "call_site_id", "screen_id")}
    scenarios = set()
    groups = defaultdict(dict)
    unresolved = []
    for index, row in enumerate(data["calls"]):
        path = f"calls[{index}]"
        check_fields(row, {*LOCATION, "exercised_scenario_ids", "unresolved_reason"}, path)
        reason = row.get("unresolved_reason")
        if reason is not None:
            identifier(reason, f"{path}.unresolved_reason")
        location = {key: row.get(key) for key in LOCATION}
        for key, value in location.items():
            if value is not None:
                identifier(value, f"{path}.{key}")
                if key in known:
                    known[key].add(value)
            elif reason is None:
                raise ValueError(f"{path}.{key} is unknown and requires unresolved_reason")

        runs = row.get("exercised_scenario_ids")
        if runs is not None:
            if not isinstance(runs, list):
                raise ValueError(f"{path}.exercised_scenario_ids must be an array or null")
            runs = {
                identifier(value, f"{path}.exercised_scenario_ids[{i}]")
                for i, value in enumerate(runs)
            }
            scenarios.update(runs)

        if reason is not None:
            unresolved.append({
                **location,
                "exercised_scenario_ids": None if runs is None else sorted(runs),
                "unresolved_reason": reason,
            })
            continue

        calls = groups[row["definition_id"], row["action"]]
        pair = (row["call_site_id"], row["screen_id"])
        if calls.get(pair) is None:
            calls[pair] = runs
        elif runs is not None:
            calls[pair].update(runs)

    return {
        "revision": revision,
        "counts": {
            "definitions": len(known["definition_id"]),
            "call_sites": len(known["call_site_id"]),
            "screens": len(known["screen_id"]),
            "exercised_scenarios": len(scenarios),
        },
        "groups": [
            {
                "definition_id": definition,
                "action": action,
                "calls": [
                    {
                        "call_site_id": site,
                        "screen_id": screen,
                        "exercised_scenario_ids": None if runs is None else sorted(runs),
                    }
                    for (site, screen), runs in sorted(calls.items())
                ],
            }
            for (definition, action), calls in sorted(groups.items())
        ],
        "unresolved": sorted(unresolved, key=json.dumps),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path, help="UTF-8 JSON file with revision and calls")
    args = parser.parse_args()
    try:
        report = group_inventory(json.loads(args.inventory.read_text(encoding="utf-8")))
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

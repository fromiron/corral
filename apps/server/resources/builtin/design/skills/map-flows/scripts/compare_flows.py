#!/usr/bin/env python3
"""Compare two revisions of a flow map and the runs recorded against each.

A regression is reported only where something that worked stopped working:
an expected end became unreachable, a state became a dead end, a failure lost
its recovery, or a run that reached a transition no longer does. Everything
else, including more or fewer actions, is a change for a person to judge.

Recorded runs are matched by their conditions: journey, scenario, input method,
viewport, and locale. Run results and the as-built layer rest only on runs
whose conditions were recorded on both sides. A run with no counterpart is
listed as uncomparable and counts neither as an improvement nor as a
regression. A regression found without such runs is still reported, and names
the runs that would contradict it; any other as-built result that such runs
would change is listed with them as withheld instead of being reported.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))

from analyze_flow import RECOVERY_ORDER, analyze, layer_transitions, load_checked  # noqa: E402
from validate_flow import DEFAULT_SCENARIO, die, latest_record, write_result  # noqa: E402

TRANSITION_FIELDS = ("from", "to", "action", "actor", "requires", "effects", "inputs", "visibility", "intent")
EFFORT_FIELDS = ("user_actions", "inputs", "screens")
LAYERS = (("intended", "intended"), ("as_built", "as-built"))
OUTCOMES_WORST_FIRST = ("failure", "blocked", "abandoned", "success")


def by_id(items: list[dict[str, Any]], key: str = "id") -> dict[str, dict[str, Any]]:
    return {item[key]: item for item in items}


# A run result holds only under the conditions it was recorded in: the journey
# and scenario (scenario ids are scoped to a journey), then the input method,
# viewport, and locale. A run that does not record its locale has the locale
# None, which matches only another run that does not record one.
CONDITIONS = ("journey", "scenario", "input", "viewport", "locale")
Conditions = Tuple[str, str, str, str, Optional[str]]


def run_conditions(journey_id: str, run: dict[str, Any]) -> Conditions:
    return (journey_id, run["scenario"], run["input"], run["viewport"], run["locale"])


def recorded_conditions(run: dict[str, Any]) -> Conditions:
    """The conditions of a recorded run file, with the defaults analyze() applies."""
    environment = run["environment"]
    return (
        run["journey"],
        run.get("scenario", DEFAULT_SCENARIO),
        environment["input"],
        environment["viewport"],
        environment.get("locale"),
    )


def describe(conditions: Conditions) -> dict[str, Any]:
    return dict(zip(CONDITIONS, conditions))


def differing_conditions(conditions: Conditions, other: Conditions) -> list[str]:
    """Names of the environment conditions that differ between two runs of one journey and scenario."""
    return [name for name, mine, theirs in zip(CONDITIONS[2:], conditions[2:], other[2:]) if mine != theirs]


def latest_results(analysis: dict[str, Any]) -> dict[tuple[str, Conditions], str]:
    """Latest step result per transition under each set of run conditions."""
    return {
        (transition["id"], run_conditions(entry["journey"], entry)): entry["result"]
        for transition in analysis["transitions"]
        for entry in transition["latest_by_conditions"]
    }


def runs_by_conditions(analysis: dict[str, Any]) -> dict[Conditions, list[dict[str, Any]]]:
    """Every run per set of conditions, oldest first: journey, scenario, input method, viewport, and locale."""
    grouped: dict[Conditions, list[dict[str, Any]]] = {}
    for journey in analysis["journeys"]:
        for run in journey["runs"]:
            grouped.setdefault(run_conditions(journey["id"], run), []).append(run)
    return grouped


def latest_runs(analysis: dict[str, Any]) -> dict[Conditions, dict[str, Any]]:
    """Latest run per set of conditions; an unsuccessful one counts when the times cannot tell."""
    return {
        conditions: latest_record(runs, "outcome", OUTCOMES_WORST_FIRST)
        for conditions, runs in runs_by_conditions(analysis).items()
    }


def entry_conditions(entry: dict[str, Any]) -> Conditions:
    """The conditions an uncomparable entry was recorded under."""
    return (entry["journey"], entry["scenario"], entry["input"], entry["viewport"], entry["locale"])


def uncomparable_runs(
    runs: dict[Conditions, list[dict[str, Any]]], counterparts: dict[Conditions, list[dict[str, Any]]], side: str
) -> list[dict[str, Any]]:
    """Runs on one side whose conditions have no run on the other side.

    Each entry names the latest run under its conditions in `run` and every run
    recorded under them, oldest first, in `runs`. When the other side has runs
    of the same journey and scenario, `differs_in` names the conditions that
    differ from the closest of them.
    """
    other = "later" if side == "before" else "earlier"
    entries: list[dict[str, Any]] = []
    for conditions, recorded in runs.items():
        if conditions in counterparts:
            continue
        entry: dict[str, Any] = {
            "side": side,
            "run": latest_record(recorded, "outcome", OUTCOMES_WORST_FIRST)["run"],
            "runs": [run["run"] for run in recorded],
            **describe(conditions),
        }
        same_scenario = [item for item in counterparts if item[:2] == conditions[:2]]
        if same_scenario:
            closest = min(
                same_scenario, key=lambda item: (len(differing_conditions(conditions, item)), repr(item))
            )
            entry["reason"] = f"no {other} run under the same input method, viewport, and locale"
            entry["differs_in"] = differing_conditions(conditions, closest)
        else:
            entry["reason"] = f"no {other} run of this journey and scenario"
        entries.append(entry)
    return entries


def compare_journeys(
    before: dict[str, Any], after: dict[str, Any], critical: dict[str, bool]
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    """Compare two analyses journey by journey, scenario by scenario, and layer by layer."""
    regressions: list[dict[str, Any]] = []
    improvements: list[dict[str, Any]] = []
    changes: list[dict[str, Any]] = []
    not_compared: list[dict[str, Any]] = []
    old_journeys, new_journeys = by_id(before["journeys"]), by_id(after["journeys"])
    for journey_id, new_journey in new_journeys.items():
        old_journey = old_journeys.get(journey_id)
        if old_journey is None:
            continue
        old_scenarios, new_scenarios = by_id(old_journey["scenarios"]), by_id(new_journey["scenarios"])
        for scenario_id in old_scenarios:
            if scenario_id not in new_scenarios:
                changes.append({"change": "scenario-removed", "journey": journey_id, "subject": scenario_id})
        for scenario_id, new_scenario in new_scenarios.items():
            old_scenario = old_scenarios.get(scenario_id)
            if old_scenario is None:
                changes.append({"change": "scenario-added", "journey": journey_id, "subject": scenario_id})
                continue
            for field, layer in LAYERS:
                old, new = old_scenario[field], new_scenario[field]
                where = {
                    "journey": journey_id,
                    "scenario": scenario_id,
                    "layer": layer,
                    "critical": critical[journey_id],
                }
                if old is None or new is None:
                    if old is not new:
                        not_compared.append(
                            {**where, "reason": f"the {layer} layer has no transitions {'before' if old is None else 'after'}"}
                        )
                    continue
                if old["meets_expectation"] and not new["meets_expectation"]:
                    regressions.append({"regression": "expected-end-lost", **where, "expect": new_scenario["expect"]})
                elif new["meets_expectation"] and not old["meets_expectation"]:
                    improvements.append({"improvement": "expected-end-gained", **where, "expect": new_scenario["expect"]})

                for state_id in new["dead_ends"]:
                    if state_id not in old["dead_ends"] and state_id in old["reached_states"]:
                        regressions.append({"regression": "dead-end-added", **where, "subject": state_id})
                for state_id in old["dead_ends"]:
                    if state_id not in new["dead_ends"] and state_id in new["reached_states"]:
                        improvements.append({"improvement": "dead-end-removed", **where, "subject": state_id})

                old_failures = {item["state"]: item["recovery"] for item in old["failure_states"]}
                for failure in new["failure_states"]:
                    earlier = old_failures.get(failure["state"])
                    if earlier is None:
                        changes.append(
                            {"change": "failure-state-added", **where, "subject": failure["state"], "recovery": failure["recovery"]}
                        )
                        continue
                    delta = RECOVERY_ORDER.index(failure["recovery"]) - RECOVERY_ORDER.index(earlier)
                    detail = {"subject": failure["state"], "before": earlier, "after": failure["recovery"]}
                    if delta > 0:
                        regressions.append({"regression": "recovery-lost", **where, **detail})
                    elif delta < 0:
                        improvements.append({"improvement": "recovery-gained", **where, **detail})

                effort = {
                    name: {"before": old[name], "after": new[name]}
                    for name in EFFORT_FIELDS
                    if old[name] != new[name] and old[name] is not None and new[name] is not None
                }
                if effort:
                    changes.append({"change": "effort-changed", **where, "effort": effort})
                if old["route"] != new["route"] and old["route"] and new["route"]:
                    changes.append({"change": "route-changed", **where, "before": old["route"], "after": new["route"]})
                if old["mandatory_transitions"] != new["mandatory_transitions"]:
                    changes.append(
                        {
                            "change": "mandatory-steps-changed",
                            **where,
                            "before": old["mandatory_transitions"],
                            "after": new["mandatory_transitions"],
                        }
                    )
    return regressions, improvements, changes, not_compared


FINDING_KINDS = ("regression", "improvement", "change")


def finding_key(item: dict[str, Any]) -> tuple[Any, ...]:
    """What a layer finding is about, without its before and after values."""
    kind = next(name for name in FINDING_KINDS if name in item)
    return (kind, item[kind], item.get("journey"), item.get("scenario"), item.get("layer"), item.get("subject"))


JourneyResult = Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]]]


def findings(result: JourneyResult) -> list[dict[str, Any]]:
    """The regressions, improvements, and changes of a journey comparison."""
    regressions, improvements, changes, _ = result
    return regressions + improvements + changes


def finding_keys(result: JourneyResult) -> set[tuple[Any, ...]]:
    return {finding_key(item) for item in findings(result)}


def as_built_ids(flow: dict[str, Any], analysis: dict[str, Any]) -> set[str]:
    """The transitions the as-built layer of an analysis may use."""
    overlay = {item["id"]: item for item in analysis["transitions"]}
    return {item["id"] for item in layer_transitions(flow, overlay, "as-built")}


def changing_runs(
    flow: dict[str, Any], paired: dict[str, Any], full: dict[str, Any], unpaired: set[Conditions]
) -> dict[Conditions, list[str]]:
    """The runs without a counterpart that change which transitions the as-built layer uses.

    A transition joins the layer through a run that reached it, and leaves it
    through runs whose results contradict its static evidence. Returns, per
    set of unpaired conditions, the runs that recorded those latest results.
    """
    without, with_them = as_built_ids(flow, paired), as_built_ids(flow, full)
    found: dict[Conditions, set[str]] = {}
    for transition in full["transitions"]:
        gained, lost = transition["id"] in with_them - without, transition["id"] in without - with_them
        if not (gained or lost):
            continue
        for record in transition["latest_by_conditions"]:
            conditions = run_conditions(record["journey"], record)
            if conditions in unpaired and (lost or record["result"] == "reached"):
                found.setdefault(conditions, set()).add(record["run"])
    return {conditions: sorted(runs) for conditions, runs in found.items()}


Key = Tuple[Any, ...]


def attribute(
    moved: list[tuple[dict[str, Any], str]],
    one_side: dict[str, set[Key]],
    sources: dict[str, dict[Conditions, list[str]]],
    uncomparable: list[dict[str, Any]],
) -> tuple[set[Key], dict[Key, list[str]], list[dict[str, Any]]]:
    """Decide what happens to each layer result the uncomparable runs would move.

    `moved` pairs a result with `appears` when it shows only when those runs
    count, or `disappears` when it holds only while they are left out. A
    result moves because of the runs of one side alone, or, when neither side
    alone moves it, of both. On that side, the runs that move it are those in
    `sources`, which change which transitions the side's as-built layer uses.

    - A regression that disappears was found without those runs, so it stays
      reported; it is returned with the runs that would contradict it, or,
      when none is singled out, every run without a counterpart on that side.
    - Any other result is withheld: it is listed in `withheld` under the
      entries of the runs that move it, or, when none is singled out, once in
      the returned unattributed list instead of under unrelated runs.

    Returns the keys of reported results to leave out, the run ids that
    contradict each kept regression, and the unattributed withheld results.
    """
    left_out: set[Key] = set()
    contradicted: dict[Key, list[str]] = {}
    unattributed: list[dict[str, Any]] = []
    for item, effect in moved:
        key = finding_key(item)
        sides = {side for side, keys in one_side.items() if (key in keys) == (effect == "appears")} or set(one_side)
        targets = [
            entry
            for entry in uncomparable
            if entry["side"] in sides and entry_conditions(entry) in sources[entry["side"]]
        ]
        if key[0] == "regression" and effect == "disappears":
            named = {run for entry in targets for run in sources[entry["side"]][entry_conditions(entry)]}
            if not named:
                named = {run for entry in uncomparable if entry["side"] in sides for run in entry["runs"]}
            contradicted[key] = sorted(named)
            continue
        if effect == "disappears":
            left_out.add(key)
        if targets:
            for entry in targets:
                entry["withheld"].append({**item, "if_counted": effect})
        else:
            unattributed.append({**item, "if_counted": effect})
    return left_out, contradicted, unattributed


def withhold(
    uncomparable: list[dict[str, Any]],
    base: JourneyResult,
    flows: dict[str, dict[str, Any]],
    paired: dict[str, dict[str, Any]],
    full: dict[str, dict[str, Any]],
    critical: dict[str, bool],
) -> tuple[set[Key], dict[Key, list[str]], list[dict[str, Any]]]:
    """Compare the journeys again with the uncomparable runs counted, and sort what moves.

    A layer result holds when it appears both with and without the runs that
    have no counterpart. A regression found without them is always reported:
    a run without a counterpart can neither create one nor hide one. Any other
    result that appears only when they count, or holds only while they are
    left out, is withheld. See `attribute` for where each one is listed.
    """
    combined = compare_journeys(full["before"], full["after"], critical)
    # Which side's runs change a result: those of one side alone, or of both.
    one_side = {
        "before": finding_keys(compare_journeys(full["before"], paired["after"], critical)),
        "after": finding_keys(compare_journeys(paired["before"], full["after"], critical)),
    }
    base_keys, combined_keys = finding_keys(base), finding_keys(combined)
    moved = [(item, "appears") for item in findings(combined) if finding_key(item) not in base_keys]
    moved += [(item, "disappears") for item in findings(base) if finding_key(item) not in combined_keys]
    sources = {
        side: changing_runs(
            flows[side],
            paired[side],
            full[side],
            {entry_conditions(entry) for entry in uncomparable if entry["side"] == side},
        )
        for side in one_side
    }
    return attribute(moved, one_side, sources, uncomparable)


def compare(
    before_flow: dict[str, Any],
    before_runs: list[dict[str, Any]],
    after_flow: dict[str, Any],
    after_runs: list[dict[str, Any]],
) -> dict[str, Any]:
    reasons = []
    if before_flow["map"] != after_flow["map"]:
        reasons.append(f"different maps: {before_flow['map']!r} and {after_flow['map']!r}")
    if before_flow["schema_version"] != after_flow["schema_version"]:
        reasons.append("different schema versions")
    if reasons:
        return {"comparable": False, "verdict": "not-comparable", "reasons": reasons}

    # Only runs whose conditions were recorded on both sides are compared, so a
    # run with no counterpart cannot decide whether a layer improved or regressed.
    paired = {recorded_conditions(run) for run in before_runs} & {recorded_conditions(run) for run in after_runs}
    before_paired = [run for run in before_runs if recorded_conditions(run) in paired]
    after_paired = [run for run in after_runs if recorded_conditions(run) in paired]
    before = analyze(before_flow, before_paired)
    after = analyze(after_flow, after_paired)
    regressions: list[dict[str, Any]] = []
    improvements: list[dict[str, Any]] = []
    changes: list[dict[str, Any]] = []

    # Structure.
    for kind, key in (("state", "states"), ("transition", "transitions"), ("journey", "journeys")):
        old, new = by_id(before_flow[key]), by_id(after_flow[key])
        for item_id in new:
            if item_id not in old:
                changes.append({"change": f"{kind}-added", "subject": item_id})
        for item_id in old:
            if item_id not in new:
                changes.append({"change": f"{kind}-removed", "subject": item_id})
    old_transitions, new_transitions = by_id(before_flow["transitions"]), by_id(after_flow["transitions"])
    for transition_id, new in new_transitions.items():
        old = old_transitions.get(transition_id)
        if old is None:
            continue
        fields = [name for name in TRANSITION_FIELDS if old.get(name) != new.get(name)]
        if fields:
            changes.append(
                {
                    "change": "transition-changed",
                    "subject": transition_id,
                    "fields": {name: {"before": old.get(name), "after": new.get(name)} for name in fields},
                }
            )

    # Runs with no counterpart. A regression found without them is always
    # reported; any other layer result counts only when it holds both with and
    # without them, and the rest is withheld under those runs.
    before_all = analyze(before_flow, before_runs) if len(before_paired) < len(before_runs) else before
    after_all = analyze(after_flow, after_runs) if len(after_paired) < len(after_runs) else after
    old_all, new_all = runs_by_conditions(before_all), runs_by_conditions(after_all)
    uncomparable = uncomparable_runs(old_all, new_all, "before") + uncomparable_runs(new_all, old_all, "after")
    for entry in uncomparable:
        entry["withheld"] = []

    # Journeys, scenario by scenario and layer by layer.
    critical = {item["id"]: item["critical"] for item in after_flow["journeys"]}
    base = compare_journeys(before, after, critical)
    left_out: set[Key] = set()
    contradicted: dict[Key, list[str]] = {}
    unattributed: list[dict[str, Any]] = []
    if uncomparable:
        left_out, contradicted, unattributed = withhold(
            uncomparable,
            base,
            {"before": before_flow, "after": after_flow},
            {"before": before, "after": after},
            {"before": before_all, "after": after_all},
            critical,
        )
    layer_regressions, layer_improvements, layer_changes, not_compared = base
    for item in layer_regressions:
        runs = contradicted.get(finding_key(item))
        regressions.append({**item, "contradicted_by_uncomparable": runs} if runs is not None else item)
    improvements += [item for item in layer_improvements if finding_key(item) not in left_out]
    changes += [item for item in layer_changes if finding_key(item) not in left_out]

    # Recorded runs, compared only under the same conditions.
    old_results, new_results = latest_results(before), latest_results(after)
    for key, result in new_results.items():
        earlier = old_results.get(key)
        if earlier is None:
            continue
        detail = {"subject": key[0], **describe(key[1]), "before": earlier, "after": result}
        if earlier == "reached" and result != "reached":
            regressions.append({"regression": "run-result-lost", **detail})
        elif earlier != "reached" and result == "reached":
            improvements.append({"improvement": "run-result-gained", **detail})
    old_runs, new_runs = latest_runs(before), latest_runs(after)
    for key, run in new_runs.items():
        earlier = old_runs.get(key)
        if earlier is None:
            continue
        detail = {**describe(key), "before": earlier["outcome"], "after": run["outcome"]}
        if earlier["outcome"] == "success" and run["outcome"] != "success":
            regressions.append({"regression": "run-outcome-lost", **detail})
        elif earlier["outcome"] != "success" and run["outcome"] == "success":
            improvements.append({"improvement": "run-outcome-gained", **detail})

    return {
        "comparable": True,
        "verdict": "regression" if regressions else "no-regression",
        "map": after_flow["map"],
        # `paired` and `uncomparable` count sets of conditions, not run files.
        "runs": {
            "before": len(before_runs),
            "after": len(after_runs),
            "paired": len(paired),
            "uncomparable": len(uncomparable),
        },
        "regressions": regressions,
        "improvements": improvements,
        "changes": changes,
        "not_compared": not_compared,
        "uncomparable": uncomparable,
        "withheld_unattributed": unattributed,
        "limits": [
            "no-regression means none of the listed regression kinds occurred in what could be compared; it is not a release decision.",
            "Changes in effort, routes, and structure are listed for a person to judge; fewer actions is not automatically better.",
            "Run results and the as-built layer use only runs whose journey, scenario, input method, viewport, and locale were recorded on both sides; a run that does not record its locale matches only another run that does not record one.",
            "Runs listed under uncomparable had no counterpart under the same conditions; they count neither as an improvement nor as a regression. A regression found without them is still reported, and contradicted_by_uncomparable names those that would make it disappear. Any other as-built result they would change, by appearing or disappearing when they count, is listed in the withheld list of the runs that change it instead of being reported, or in withheld_unattributed when no run is singled out.",
            "runs.paired and runs.uncomparable count sets of conditions, not run files. A no-regression with no paired run compares no recorded run: only the maps and their static evidence were compared.",
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Compare two revisions of a flow map and their recorded runs, and report regressions."
    )
    parser.add_argument("before", type=Path, help="Earlier flow map (*.flow.json).")
    parser.add_argument("after", type=Path, help="Later flow map (*.flow.json).")
    parser.add_argument("--before-runs", type=Path, help="Runs directory for the earlier map. Defaults to 'runs' next to it.")
    parser.add_argument("--after-runs", type=Path, help="Runs directory for the later map. Defaults to 'runs' next to it.")
    parser.add_argument("--before-revision", help="Use only earlier runs recorded at this product revision.")
    parser.add_argument("--after-revision", help="Use only later runs recorded at this product revision.")
    parser.add_argument("--no-runs", action="store_true", help="Compare the maps only and ignore recorded runs.")
    parser.add_argument("--output", type=Path, help="Write the JSON result to this file.")
    args = parser.parse_args()

    # The revision filter applies before the runs are checked against each map,
    # so one store can hold the runs of both revisions.
    before_flow, before_runs = load_checked(
        args.before, args.before_runs, args.no_runs, revision=args.before_revision
    )
    after_flow, after_runs = load_checked(args.after, args.after_runs, args.no_runs, revision=args.after_revision)
    try:
        result = compare(before_flow, before_runs, after_flow, after_runs)
    except ValueError as exc:
        die(str(exc))
    write_result(result, args.output)
    return 0 if result["verdict"] == "no-regression" else 1


if __name__ == "__main__":
    raise SystemExit(main())

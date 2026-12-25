# Analysis and comparison

Read this file when interpreting the output of `analyze_flow.py` or
`compare_flows.py`, or when handing a finding to another skill.

## What is computed

For each journey and scenario the analysis searches every combination of state
and facts reachable from the entry. It does this twice:

- **intended** — approved and proposed transitions only: what the design
  allows;
- **as-built** — transitions a run reached, plus those observed or inferred
  from `code`, `screenshot`, or `live` that no run contradicts: what the product
  allows as far as the evidence goes. Evidence from `design` or `documentation`
  does not count here.

A layer is `null` when it has no transitions: nothing designed, or nothing
built yet.

| Result | Definition | Read it as |
|---|---|---|
| `meets_expectation` | The expected end, success or a way out, is reachable | A route exists in that layer. On the intended layer it says nothing about the product |
| `route` | The route with the fewest user actions | One route, not the route people take |
| `user_actions`, `inputs`, `screens` | Counts along that route | Effort, reported separately and never summed. Fewer is not automatically better: a confirmation step adds an action on purpose |
| `route_evidence` | Evidence states along the route. A step is `measured` only when a run of the same journey and scenario reached it. On the as-built layer, a step known only from a design or a document is `unknown` | How much of the route a run has verified in this scenario |
| `mandatory_transitions` | Steps on every route to the expected end | Where discoverability matters most, because there is no way around them |
| `unavailable_transitions` | Actions whose conditions never hold in this scenario | Expected for the other branch of a condition; a finding when the person has no alternative |
| `dead_ends` | Reached states with no route to success or to a way out | The person is stuck. Also covers loops with no way out |
| `failure_states` | Each reached failure: `recoverable`, `exit-only`, or `trapped` | Whether the person can still reach the goal after the failure |

`parity` uses the vocabulary of `review-components` for approved transitions:
`aligned` when a run reached it, `drift` when the latest run under any set of
conditions was blocked or diverged, `unknown` when there is static evidence of
the product and no run, and `not-inspected` when nothing shows the product.

Each transition keeps the latest result of its step per journey, scenario,
input method, viewport, and locale in `latest_by_conditions`, so a later run
under one set of conditions never replaces a result recorded under another.
`latest_by_input` summarizes that list per input method; when an input
method's results differ between conditions, it shows the failure.

Runs are ordered by the instant `recorded_at` names. A date without a time
covers its whole day, and a value without an offset is read as UTC. When the
times cannot tell which run is later, the unsuccessful result counts. This is
settled for each step and for the outcome of the run separately, and a run that
repeats a step counts with its last result. Record a time as well as a date when
a retest follows a failure on the same day. In a comparison this applies to both
revisions, so an earlier revision with such a tie reads as already failing.

With `--revision`, evidence gathered at another revision is marked stale. Stale
evidence still shows what was true then; it does not show what is true now.

## Signals and who judges them

Signals are findings, ordered with broken behavior first. Raise them on the
as-built layer when it exists.

| Signal | Meaning | Hand to |
|---|---|---|
| `goal-unreachable` | No route reaches the goal. `designed: true` means the design does and the product does not | Report it; fix on request |
| `exit-missing` | A scenario that should end in a way out has none | Report it |
| `dead-end` | States with no way on and no way out | `plan-structure` when navigation is missing |
| `failure-without-recovery` | A failure the person cannot recover from | `review-components` for the error state's contract |
| `run-drift` | The latest run under some conditions was blocked or diverged. `working` and `broken` compare input methods under the same journey, scenario, viewport, and locale, listed in `conditions` | `check-accessibility` when keyboard or assistive technology failed where another input worked |
| `guard-not-enforced` | A run passed a step whose condition was unmet | Correct the product or the map |
| `mandatory-step-not-persistent` | An unavoidable step of a critical journey is contextual or disclosed | `review-components` to judge visibility and disclosure cost |
| `critical-route-unverified` | Steps of a critical route no run of that scenario has reached | `verify-changes` |
| `unmapped-step` | A run performed an action missing from the map | Add it to the map with intent `none` |
| `unplanned-path` | Paths the product has, by its own evidence or a run, without a design decision | The owner approves or removes them |
| `awaiting-approval` | Proposed transitions | The owner |
| `stale-evidence` | Evidence from another revision | `verify-changes`; record a new run |

Pass the transition ids, the journey and scenario, and the evidence state with
each handoff. Do not judge another skill's question here: this skill reports
that an unavoidable step sits in a menu; `review-components` decides whether
that is acceptable.

## Comparison

`compare_flows.py` compares two maps of the same flow and the runs recorded
against each. It names a **regression** only where something that worked
stopped working:

- the expected end became unreachable;
- a state became a dead end;
- a failure lost its recovery;
- a transition a run used to reach is now blocked or diverged;
- a run that ended in success no longer does.

The reverse cases are **improvements**. Everything else is a **change**: more
or fewer actions, a different route, different unavoidable steps, added or
removed states and transitions. A change needs a person's judgment and is
never counted as a gain or a loss.

### Which runs are compared

A run result holds only under the conditions it was recorded in. The
comparison pairs the latest run, and the latest result of each step, under the
same:

- journey and scenario, because scenario ids such as `default` are scoped to
  one journey;
- input method;
- viewport;
- locale. A run that does not record its locale matches only another run that
  does not record one, so record the locale on every run.

The revision, target, method, and tool may differ; the revision is what is
being compared. The as-built layer on each side is built from paired runs and
the map's static evidence. A run with no counterpart can neither decide
whether a layer improved or regressed nor hide a regression:

- A regression found from paired runs and the maps' evidence is always
  reported. When runs with no counterpart would make it disappear,
  `contradicted_by_uncomparable` names them. The regression still holds on
  the paired runs and the maps' evidence; those runs show only what happened
  under their own conditions.
- Any other layer result, including a regression that shows only when such
  runs count, is reported only when it holds both with and without them.
  Otherwise it is withheld.

A run with no counterpart under the same conditions is listed in
`uncomparable`, never in improvements or regressions. Each entry names the
`side` it came from (`before` or `after`), its conditions, the latest run
recorded under them in `run`, and every run recorded under them, oldest
first, in `runs`. When the other side has runs of the same journey and
scenario, `differs_in` names the conditions that differ from the closest of
them, such as `["locale"]`. `withheld` lists the results that the entry's
runs would change, because their latest step results change which
transitions their side's as-built layer uses. `if_counted` is `appears` for
a result that shows only when the runs count, such as an expected end lost
because the only run that reached it was recorded in another locale, and
`disappears` for one that holds only while they are left out, such as a
recovery gained on static evidence that a run contradicts. A withheld result
that no run on its side can be singled out for is listed once in
`withheld_unattributed` instead of under unrelated runs. To compare such a
run, record one under the matching conditions. `not_compared` lists journey
layers that have no transitions on one side.

`runs.paired` counts the sets of conditions recorded on both sides and
`runs.uncomparable` those recorded on one side only; `runs.before` and
`runs.after` count run files.

`no-regression` means none of the kinds above occurred in what could be
compared. It is not a release decision and not a usability result, and it
says nothing about uncomparable runs. With no paired run, it compares no
recorded run: only the maps and their static evidence were compared.

### Comparing with an earlier commit

To compare with an earlier commit in the same store, write the earlier map to
a path you choose outside the project, such as a file in the system's
temporary directory, and select runs by revision. The revision flags choose
the runs before they are checked against each map, so one store can hold the
runs of both revisions. A review-only request allows this temporary file
because it changes no project file; delete it when the comparison is done.

```bash
git show <earlier>:ux-flows/checkout.flow.json > <temporary-path>/checkout.flow.json
python scripts/compare_flows.py <temporary-path>/checkout.flow.json ux-flows/checkout.flow.json \
  --before-runs ux-flows/runs --before-revision <earlier> --after-revision <later>
```

## Limits to state in every report

- The map is a model written by a person or an agent; it can be wrong or
  incomplete, and an unmodeled path is invisible to the analysis.
- A run shows one execution under its recorded conditions.
- None of this measures comprehension, discoverability, satisfaction, or
  conversion.

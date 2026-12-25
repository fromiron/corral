# Composition map

Use this file when a focused skill cannot be invoked. When the focused skill's
package is readable at `../../<skill-name>/SKILL.md` relative to this file,
follow that `SKILL.md` and its bundled files instead; the contracts below are
summaries. When it is not readable, these contracts are the **limited** level:
they keep handoffs consistent, but they do not include the focused skill's
scoring rules, schemas, validators, or renderers. Report every limited step as
limited, and do not claim a check or script that is not available ran.

## Delivery order

Preserve the entry skill's delivery convention in this path too: diagnose,
plan, apply requested edits, then verify the changed artifact. Review-only
requests leave artifact files unchanged and include locations, evidence,
minimal fixes, and verification methods. For edits, include the actual diff or
changed-file paths, checks run and results, unverified items, and rollback.
Repeat affected checks after later edits. The JSON handoffs below keep their
existing schemas; record delivery details in the accompanying report.

## Handoff contracts

### Audit design (`audit-design`)

Limited level: run only the quick-pass contract. Record the artifact, user,
task, and inspected material; list up to five material findings with evidence
state (`observed`, `measured`, `inferred`, `unknown`), location, impact,
smallest fix, and verification method; report directly observed hard failures.
Do not produce category scores, a quality or slop-risk score, or a verdict:
the rubric and scorer belong to `audit-design`. Mark accessibility, reflow,
keyboard, and reduced-motion as unknown unless directly verified. Do not infer
AI authorship from style.

### Verify content (`verify-content`)

Produce:

```json
{
  "context": {
    "artifact_type": "",
    "primary_user": "",
    "primary_task": "",
    "success_condition": ""
  },
  "facts": [],
  "content_groups": {
    "identity": [],
    "offer": [],
    "task_support": [],
    "proof": [],
    "constraints": [],
    "actions": []
  },
  "contradictions": [],
  "missing": [],
  "prohibited_generation": [],
  "safe_claims": [],
  "allowed_placeholders": [],
  "questions": []
}
```

Each fact has an id, the claim, a status (`verified`, `inferred`, `placeholder`,
or `prohibited`), its sources, and, when known, its owner and date. Only
`verified` and `inferred` facts go in a content group; a prohibited fact may sit
in `constraints` as material that must not be said. A claim a draft makes
without a source is `prohibited` until someone approves it, or it goes in
`missing`; it is never a placeholder. Omit a group, or leave it empty, when the
sources do not support it.

### Plan structure (`plan-structure`)

Produce:

```json
{
  "status": "final",
  "primary_user": "",
  "primary_task": "",
  "dominant_grammar": "",
  "organizing_key": "",
  "content_sequence": [],
  "navigation": {"mode": "none", "items": []},
  "responsive_reflow": [],
  "growth_test": "",
  "rejected_patterns": [
    {"pattern": "", "reason": ""},
    {"pattern": "", "reason": ""}
  ],
  "hybrid_justification": null,
  "unknowns": []
}
```

`hybrid_justification` is required text when the grammar is
`justified-hybrid` and stays `null` otherwise. Each rejected pattern names a
grammar other than the chosen one. While the primary user, task, or
publishable content is not grounded, set `status` to `provisional`, write
`unknown` for a user or task nobody supplied instead of guessing one, and list
each gap in `unknowns`.

### Map flows (`map-flows`)

Limited level: describe each journey in prose and one table. Record the user,
goal, and success condition; the states the person passes through; the action
between each pair of states; the conditions on those actions; and every
failure with its way back or out. Label each path as designed (`approved` or
`proposed`) or as found in the product, and give its evidence state. A designed
path is not evidence that the product has it.

The flow map and run schemas, the validator, the route and recovery analysis,
the regression comparison, and the rendered map belong to `map-flows`. At the
limited level, do not report reachability, route counts, or a regression
result as computed, do not record a run, and do not write flow map files.
Report a dead end or a missing recovery path only where the supplied material
shows it directly, and label the rest inferred or unknown.

### Review components (`review-components`)

Produce:

```json
{
  "component": "",
  "purpose": "",
  "primary_user_task": "",
  "source_of_truth": {
    "surface": "design | documentation | code | live | split",
    "location": "",
    "owner": "",
    "change_process": ""
  },
  "evidence": [],
  "anatomy": [],
  "variants": [],
  "states": [],
  "responsive_behavior": [],
  "content_rules": [],
  "accessibility": [],
  "token_mappings": [],
  "parity": [],
  "exceptions": [],
  "findings": [],
  "accepted_risks": [],
  "unknowns": []
}
```

For each applicable state, separate visual treatment, runtime behavior,
accessible representation, and evidence. Required failures, unknowns, or parity
drift remain release blockers, and so does a required `aligned` parity record
without an `evidence_state`. Do not copy another system's variants or
dimensions into the project. Preserve a justified identity or task exception
with evidence, owner, and a review trigger.

When affordance, action priority or visibility, grouping, or system adoption is
in scope, also produce the optional interaction-governance extension:

```json
{
  "artifact": "",
  "decision_context": "",
  "evidence": [],
  "affordance_mappings": [],
  "action_groups": [],
  "action_visibility": [],
  "grouping_decisions": [],
  "system_lifecycle": {
    "applicable": false,
    "system_scope": "",
    "governance_model": "not-applicable",
    "authoritative_surfaces": [],
    "contribution_process": "",
    "decision_process": "",
    "versioning_and_changelog": "",
    "roadmap": "",
    "adoption_strategy": "",
    "legacy_mapping": "",
    "coexistence_rules": "",
    "deprecation_gate": "",
    "owners": [],
    "required": false,
    "status": "not-applicable",
    "evidence_state": "observed",
    "evidence": ""
  },
  "findings": [],
  "accepted_risks": [],
  "unknowns": []
}
```

For affordances, compare visual treatment, perceived role, and actual behavior.
For each decision context, declare primary, secondary, and destructive actions,
or record the evidence-backed reason for zero or multiple primary actions. For
action visibility, record importance, frequency, disclosure steps, reason,
space evidence, and alternative path. A design-system lifecycle does not pass
without reviewable ownership, current-to-target mapping, bounded coexistence,
and a deprecation gate.

When a container resizes during interaction, such as a dialog whose tabs,
filters, or validation messages change its height, name the control people
operate repeatedly and the edge it sits next to, and check whether that edge
stays still. The fix pins that edge instead of centering on the axis that
changes, sets `transform-origin` on that edge for an animated change, keeps the
far edge inside the viewport, and scrolls the growing region inside the
container. Label a shift measured only from coordinates read at runtime,
including each animation frame, observed from a rendering or recording, and
inferred from CSS alone.

### Compare action outcomes (`compare-action-outcomes`)

At the limited level, compare supplied callers of the same action under
equivalent object, revision, permissions, state and input conditions.
Record the explicit capability option that explains each exception.
Different callbacks alone do not justify different effects. Trace the
parent action and compare A/B results, impact, evidence and the smallest
regression check. Flag unresolved callers and contradictory tests. Keep
source-only runtime claims inferred or unknown. Do not claim a complete
inventory, a helper run or an executed comparison from source alone.

### Verify action recovery (`verify-action-recovery`)

At the limited level, read supplied traces only. Follow one intent by target,
revision and operation ID. Contrast the user's view, acknowledgement and
authoritative result in event order. Separate attempts from effects, definitive
rejection from uncertainty and older replies from newer drafts. Report the
remaining safe read-only check. Never infer success from a dismissed alert,
authorize a retry from a missing receipt, inject faults or replay a write.

For both steps, use synthetic, redacted identifiers. Omit private content,
local paths, secrets and request bodies. Pass matching evidence forward
with its conditions. Never claim an unavailable skill ran.

### Review visuals (`review-visuals`)

Produce:

```json
{
  "artifact": "",
  "observed": {},
  "limits": {},
  "radius_scope": "none | evaluated | unknown",
  "radius_scope_evidence": "",
  "radius_relationships": [],
  "exceptions": []
}
```

`observed` and `limits` use the same metric names. A token proposal is a
separate deliverable with its own schema in `review-visuals`; report a
recommended proposal in prose, not inside this object.

For shared nested contours, record either the inward semantic token step or a
measured concentric offset. Classify independent components and pills instead
of forcing them into the shared-contour rule. Produce unresolved overages and
radius mismatches. Do not treat default limits or another system's pixel values
as universal laws. When spacing, containers, or typography are in scope, also
record semantic spacing roles, responsive mappings, container ownership, and
the actual font, fallback, script, language, size, weight, letter spacing, line
height, line length, project token, and rendered evidence. Do not use an
external typography table as a pass/fail threshold.

Separate four paths: auditing or normalizing an existing system, proposing a
new system, verifying a rendered proposal, and building proposal files. When
shared tokenization would help, recommend it with exact proposed names and
values and distinguish primitive values from semantic roles. Create the
proposal JSON and the self-contained HTML page only when the user asks for or
chooses that deliverable; then follow the `review-visuals` token proposal
procedure: write the JSON, validate it, render it with the bundled renderer
where Python is available, inspect it at wide and narrow viewports, and report
both paths without implying adoption.

When normalizing, trace numeric proposals to inspected project or rendered
evidence; if that evidence is unavailable, leave values `unknown` instead of
inventing a complete scale. When the user asks for a new system and no project
tokens exist, label each new value as a design hypothesis with its rationale,
keep supplied project values as observed, propose a dark theme beside light as
hypotheses checked for contrast unless the user or brief excludes it, and leave
its adoption as an open decision. Report contrast or reflow as measured only
after checking the rendered proposal.

Trim short display text with `text-box: trim-both cap alphabetic` by default:
headings, control and badge labels, text beside icons, and decorative text such
as metric values and step numbers. Leave long-form body copy, truncated text,
and editable fields untrimmed. Set it on the text element or its shared style,
never in a global reset or on a flex or grid wrapper. In an existing product,
propose it together with the spacing it changes; a missing trim is a
low-priority suggestion.
Keep clearance on text that clips or truncates, keep the interactive size of
trimmed controls, and keep the layout correct where `text-box` is unsupported.
Korean, Japanese, and fallback fonts have their own metrics, so judge them only
in a rendering; without one, the result stays unknown.

Before proposing token values, ask once whether to make an AI proposal or a
guided one, unless the request already says. A guided proposal asks the
user's direction questions together in one message and records each answer;
at the limited level the question bank is unavailable, so ask in plain words
about color family, screen theme, type style, and corner style, and record the
answers in the report. When no answer is possible, such as in a non-interactive
run, make the AI proposal. Colors may be written as hex, `rgb()`, `rgba()`, or
`oklch()`. Name each proposed typeface with its fallback, the scripts it must
cover, and its license, or `unknown`; do not claim that a font service serves a
family you have not confirmed.

The proposal schema, validator, renderer, and HTML template belong to the
`review-visuals` package. At the limited level they are unavailable: present
the proposal as a table in the report, state that the deterministic checks and
rendering were not run, and do not hand-build a page that claims to follow the
bundled template.

### Edit copy (`edit-copy`)

For each material copy decision, show:

- locale and location;
- original;
- decision: `correct`, `suggest`, or `keep`;
- issue and evidence status;
- proposed copy when changed;
- evidence and product-voice or language basis;
- unresolved information.

When multiple locales or localized runtime strings are in scope, also compare
meaning, task, terminology, and action priority. Map each canonical message key
to its supplied locale-catalog entries and flag missing or misaligned keys.
Record whether placeholders, markup, plural or select branches, and
locale-aware formatting responsibilities remain intact; do not require
word-for-word parity.

### Review motion (`review-motion`)

For timing alone, compare like roles and triggers. Give the current token,
delay and curve where known, reason for any variation and the smallest
proposal. Distinguish a proposal from an applied change. Check immediate
feedback and reversal. A larger surface can need longer. Retain supported
brand expression when repetition, delay and safety checks allow it.
Report normal playback and the reduced alternative separately. Source
declarations alone cannot verify either. No full inventory is needed.

For a full review, record for each pattern:

- an id;
- trigger;
- purpose;
- essential or nonessential;
- keep, reduce, replace, or remove;
- the information it conveys, if any;
- reduced-motion behavior;
- equivalent static state, or, for essential motion without one, the reason
  the motion itself is the content;
- for a size transition, the edge it is anchored to and the control it
  protects;
- whether it starts automatically, lasts more than five seconds, runs beside
  other content, and has a way to pause, stop, or hide it;
- the evidence state of the reduced-motion behavior.

Replace or remove scroll hijacking. A native scroll effect must leave
content available without motion. Nonessential interaction motion needs
a reduction or disable path. Moving content that starts automatically,
lasts more than five seconds beside other content and cannot be paused,
stopped or hidden fails unless the movement is essential to the activity.
Brand expression alone cannot establish essentiality. Flashing needs an
analysis of the rendered content. Record unchecked behavior in `unknowns`.

### Check accessibility (`check-accessibility`)

For each check, record:

- an id, the criterion or requirement, and its level;
- whether the project requires it;
- status: pass, fail, unknown, or not applicable;
- evidence and its evidence state (`observed`, `measured`, `inferred`, or
  `unknown`); a pass never rests on `unknown`, and a keyboard, focus, reflow,
  reduced-motion, or status-message pass needs `observed` or `measured`;
- impact;
- fix;
- verification method.

A report with no failed check and no required unknown check has no reported
blockers. That is neither release readiness nor WCAG conformance; list the
criteria that were not checked.

### Verify changes (`verify-changes`)

When the user asked for deletion or consolidation, keep those decisions and a
reversible change plan in scope; a request to verify a change makes no new
deletions. Apply authorized changes before final checks; leave proposals
unapplied for review-only requests. Repeat affected checks if verification
prompts an additional edit.

Declare the operation (`review` or `edit`) and the verification scope. Use
targeted verification for a narrow change: check the changed content,
contract, and behavior, and record unaffected checks as `out-of-scope`. A
targeted result is never release readiness. Use release verification only
when a release decision is requested; it allows no `out-of-scope` checks.
Verify a broad change without that request across every changed surface, with
no release claim. Observed hard failures are reported in either scope.

In release verification, run the ten baseline tests: deletion, substitution,
semantic structure, glance hierarchy, primary task, growth, reflow, keyboard
and focus, reduced motion, and provenance. A release verification needs at
least one baseline check executed to a pass or a fail on observed or measured
evidence; a report whose baselines are all not applicable, unknown, or
inferred is not a pass.
In either scope, when nested rounded surfaces
exist or changed, also run nested-radius coherence verification. When reusable
components changed, verify required anatomy, states, content, responsive
behavior, accessibility, and design-code parity. When affordances, action
hierarchy, disclosure, grouping, or a design-system migration changed, run the
matching conditional checks. When normal motion changed, require both
`motion-playback` and `reduced-motion`. Exercise first feedback, interruptions,
final state and focus in each mode. Record each result separately. A mode
that could not be exercised remains required and unknown.
When a mapped journey changed, repeat the affected runs and record
the result as `journey-paths`. It stays unknown when no
required run pairs with an earlier run under the same journey, scenario, input
method, viewport, and locale. When a container that resizes during interaction
changed, read the operated control's position at runtime before the change,
on each animation frame during it when the change is animated, and after it
settles, with normal and reduced-motion preferences, and record
`control-anchor-stability`; it passes only on measured coordinates that never
move more than `1px`. When spacing, containers, typography, `text-box`
trimming, or a token proposal changed, run the matching checks and record them
as `custom`. A pass on `primary-task`, `keyboard-focus`, `reflow`,
`motion-playback`, `reduced-motion`, `assistive-technology` or `journey-paths`
needs observed or measured runtime evidence. Screenshots and inferences
cannot pass these checks. Record untested behavior as unknown.

## Dependency rules

- Structure depends on grounded user needs and content.
- A flow map depends on a stated user, goal, and success condition.
- A designed path is not evidence that the product has it; a path counts as
  verified only when a recorded run reached it.
- A lower action count cannot override recovery, confirmation of a destructive
  action, or accessibility.
- Copy cannot add facts absent from grounding.
- Component contracts cannot infer runtime support from a design file.
- Design-code parity cannot pass while a required surface is failed, unknown,
  or materially drifting.
- Affordance mapping cannot pass from visual similarity without actual behavior
  or semantic evidence.
- Action priority is scoped to a decision context, not imposed as a page-wide
  quota.
- A disclosed or unavailable important action cannot pass from mere existence;
  its reason and path must be reviewed.
- Design-system adoption cannot pass from a component inventory alone.
- Visual budgets cannot override accessibility or justified identity.
- External spacing, layout, typography, color, iconography, and component values
  cannot override project tokens, behavior, or rendered evidence.
- A low radius-token count cannot override a measured nested-contour mismatch.
- Motion cannot carry information without a static equivalent unless it is
  essential and the reason is recorded.
- Pruning cannot delete evidence required for trust or task completion.
- A score cannot override a hard failure.

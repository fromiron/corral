# Interaction governance

Read this file when affordances, competing actions, disclosure, grouping cues,
or the position of controls inside a container that resizes during interaction
are material to the request. A component-state or parity review does not need
it. Run the commands below from the `review-components` skill directory.

## Procedure

1. Map repeated visual treatments to perceived roles and actual behavior. Check
   both directions: similar treatments should create compatible expectations,
   and materially different behavior should remain distinguishable.
2. For each decision context, identify the primary, secondary, destructive, or
   intentionally equal-priority actions. Do not impose one primary action on an
   entire application when the contexts are independent.
3. Record whether each important action is persistent, contextual, disclosed,
   or unavailable. Require evidence for hiding primary, frequent, or recovery
   actions, and record an equivalent discoverable path where one is required.
4. For each relationship, inventory proximity, alignment, similarity, and
   container cues. Retain a container when it communicates a real boundary,
   state, interaction, or repeated-record need—not merely to make the region
   appear designed.
5. For each container whose size changes while people operate controls inside
   it, identify the edge next to those controls and check whether that edge
   stays still across the interaction. Follow
   [Control anchor stability](#control-anchor-stability).

## Report

The interaction-governance extension is optional and does not invalidate an
existing component-contract report that is outside this scope. Use:

- [assets/interaction-governance.schema.json](../assets/interaction-governance.schema.json)
- [assets/interaction-governance-example.json](../assets/interaction-governance-example.json)

Validate:

```bash
python scripts/validate_interaction_governance.py path/to/interaction-governance.json
```

The validator checks the declared contract and fail-closed gates. It does not
operate the interface, measure real discoverability, establish conversion
impact, or prove usability. Set `system_lifecycle.applicable` to `false` unless
a shared system's adoption or migration is in scope.

A passing action group or grouping decision needs `observed` or `measured`
evidence, because an action group records keyboard and reading order and a
grouping decision is tested with keyboard focus. The validator rejects an
`inferred` pass on either, as the base validator does for other runtime
checks. The other gates may pass on `inferred` evidence; no gate passes on
`unknown`.

A report may carry findings alone, as an anchor-only review does. Leave the
interaction arrays empty and give each finding a location and an evidence
state. The validator accepts the report and adds a `coverage:findings-only`
blocker, because no gated check was recorded to establish release readiness.

## Affordance mapping

Record the relationship among:

- visual treatment;
- perceived role or expected operation;
- actual behavior;
- state meaning;
- input paths;
- evidence and exception status.

Check both directions:

1. Elements with the same or materially similar treatment should support
   compatible expectations. A filled action surface should not also represent
   inert metadata unless the difference remains clear through semantics,
   context, and interaction cues.
2. Elements with materially different behavior, risk, or state should remain
   distinguishable when users must tell them apart.

This is not a requirement for every action to look unique. Reuse is desirable
when behavior and priority are compatible. A different treatment also needs a
reason; decorative variation is not a substitute for a contract.

Record a justified exception in the report's `findings` or `accepted_risks`
with the expected interpretation, evidence, owner, accessibility
representation, and review trigger; the mapping entry itself has no fields for
them.

## Action priority by decision context

Evaluate action hierarchy within one user decision, task stage, or repeated
record—not as a universal rule that an entire page or application may contain
only one primary action.

For each decision context record:

- user decision;
- primary action, when one exists;
- secondary alternatives;
- destructive or exceptional actions;
- keyboard and reading order;
- visual prominence;
- evidence for equal priority or for intentionally having no primary action.

Prefer one primary action when the task has a default next step. Do not invent a
primary action for neutral navigation, peer choices, editors with independent
tool groups, or other contexts where the product evidence establishes no single
default.

Keep destructive actions distinguishable from routine primary actions. Visual
priority must not change accessible order or naming in a way that obscures the
task.

## Action visibility and disclosure cost

Classify actions as:

- `persistent` — directly available in the current context;
- `contextual` — appears when the relevant object or state is active;
- `disclosed` — available after opening an explicit menu, panel, or details
  control;
- `unavailable` — not provided in the current context or reachable path.

For each action record importance, expected frequency, recovery value,
disclosure steps, available-space evidence, hiding reason, and any equivalent
visible path.

An overflow menu is not automatically a defect. Disclosure may be appropriate
for destructive, advanced, low-frequency, permission-sensitive, or
space-constrained actions. Conversely, a primary, frequent, or recovery action
should not pass merely because it technically exists. Hiding it requires a
supported reason and an adequate discoverable path.

Do not infer frequency from visual prominence. Use research, analytics, product
requirements, or an explicit inference label.

When the project keeps a flow map, an action that every route to a journey's
goal passes through is required for that journey; take that fact, the action's
recorded visibility, and the number of steps needed to reach it from the map.
The map shows that the step is unavoidable. Whether hiding it is acceptable is
still decided here, with a reason and an adequate path.

## Grouping cues and container strength

Relationships can be communicated through:

- proximity;
- alignment;
- similarity;
- a shared container.

A container is a strong cue and adds visual and implementation weight. Use the
lightest sufficient set of cues for the relationship, but do not require a fixed
order in every interface.

Retain or add a container when it communicates a real boundary, selected or
editable state, interaction target, repeated record, drag region, ownership,
error scope, or other task-relevant grouping. Remove it when proximity,
alignment, and similarity preserve the same relationship and the container adds
no state, boundary, or interaction value.

Test the result with real content growth, responsive reflow, keyboard focus,
and the semantic source order. A borderless layout is not simpler when the
relationship becomes ambiguous.

## Control anchor stability

A container that changes size during interaction keeps its controls under the
pointer, finger, or eye only when the edge next to those controls stays still.
When that edge moves, the control slides away from where the person last
operated it, and a repeated tap or click can land on something else.

### Scope

Apply this section only to containers whose content changes size in response
to interaction, such as:

- tabs, filters, segmented controls, chips, and steppers that swap the content
  below them;
- toggles and disclosures that show or hide fields;
- validation errors and helper text that appear after input;
- loading, empty, and result states that replace one another;
- result lists that grow or shrink as people type or filter.

A dialog, popover, sheet, or section whose height does not change after it
opens is out of scope. Centering a static confirmation or alert dialog is not a
defect; do not move its anchor.

### Patterns to inspect

- A dialog, popover, or sheet centered on the vertical axis whose content
  changes height between states. Examples are `top: 50%` with a `-50%`
  translate, `place-items: center`, `align-items: center` or `items-center`
  on an overlay, and `margin-block: auto` (`my-auto`). Centering moves both
  edges by half of every height change, so controls at the top move too.
- A centered section or row with controls placed above content that changes
  height, such as a filter bar above a result list.
- Controls placed below changing content—composers, bottom sheets, action
  bars, toasts—whose container is anchored at the top or centered, so the
  controls move as the content grows.

### Remediation

Pin the edge next to the controls people operate repeatedly, and let only the
far edge absorb the size change:

- controls above changing content: pin the top edge, for example
  `top: max(1rem, 12dvh); translate: -50% 0; transform-origin: top;` in place
  of `top: 50%; translate: -50% -50%;`;
- controls below changing content: pin the bottom edge, for example
  `bottom: max(1rem, env(safe-area-inset-bottom)); transform-origin: bottom;`
  with the content growing upward.

Set `transform-origin` to the pinned edge as part of the same fix. It does not
change the settled layout, but a scale-based open or close animation then grows
from the pinned edge, so that edge stays still during the animation. With the
default centered origin, the edge and the controls next to it travel while the
animation runs even though the settled layout is pinned.

`transform-origin` holds only the container's own edge. Scaling the whole
container still moves every control that sits away from that edge, in
proportion to its distance from it, while the animation runs. When controls
must stay still during a height change, do not animate it by scaling the whole
container; animate the growing region itself, for example its `height` or
`clip-path`, or change the size without animation.

Pair single-edge pinning with overflow protection so the moving far edge never
pushes content off-screen:

- bound the container with a `max-height` in dynamic viewport units that
  subtracts the pinned offset, a margin at the far edge, and—under the default
  `content-box`—the container's own vertical padding and border; for a
  container with `1.5rem` padding and a `1px` border, that is
  `max-height: calc(100dvh - max(1rem, 12dvh) - 1rem - 2 * 1.5rem - 2px)`.
  Without that subtraction the padding and border are added to the bound and
  the far edge can still leave the viewport. Switching to
  `box-sizing: border-box` also works, but it shrinks a declared `width` by
  the same padding and border, so adjust the width or prefer the subtraction;
- scroll inside the region that grows, for example `overflow-y: auto` on the
  panel body, rather than letting the page or the pinned controls scroll.
  When the whole container scrolls, the pinned controls scroll with the
  content and jump back when a shorter state resets the scroll position;
- where an on-screen keyboard can cover the container, test with the keyboard
  open. Whether the keyboard resizes the viewport depends on the browser and
  the `interactive-widget` viewport setting, so `dvh` alone does not prove the
  container stays visible.

When fixing an anchor-edge defect in isolation, change only the anchored edge
and the overflow bounds it needs. Keep the existing visual design, spacing
tokens, and animation timings; route any animated height change to
`review-motion`. When `review-motion` is not installed, leave the animation
unchanged and record its review as a follow-up.

### Evidence

- A position change read from CSS or markup without running the interface is
  `inferred`.
- A shift seen in a rendered interface or recording is `observed`.
- A shift is `measured` only when the active control's
  `getBoundingClientRect()` coordinate, or an equivalent runtime DOM
  measurement, was read before and after the state change.

Record each defect as a finding in the report with the file and line, the
control that moves, the edge to pin and why, and the before and after
coordinates when measured. A measured finding looks like this; with `observed`
or `inferred` evidence, leave out the coordinates:

```json
{
  "severity": "medium",
  "location": "src/components/FilterDialog.css:14 (.filter-dialog)",
  "problem": "The dialog is centered with top: 50% and translate: -50% -50%, so the tab row moves with every panel height change. The active tab's getBoundingClientRect().top read 212px on the Status tab and 168px after switching to the Date tab, whose panel is 88px taller.",
  "impact": "A repeated click on the tab row can land on a different tab.",
  "smallest_change": "Pin the top edge next to the tabs with top: max(1rem, 12dvh); translate: -50% 0; transform-origin: top; and scroll the panel body with overflow-y: auto inside a max-height bound.",
  "verification": "Read the active tab's getBoundingClientRect().top before the switch and after it settles, and on each animation frame between them when the change is animated, with normal and reduced-motion preferences; pass only if no reading moves more than 1px.",
  "owner": "Orders team",
  "evidence_state": "measured",
  "confidence": "high"
}
```

Verify the fix with the `control-anchor-stability` test in `verify-changes`.
When `verify-changes` is not installed, read the active control's
`getBoundingClientRect()` before the change, on each animation frame during the
transition when the change is animated, and after it settles, with normal and
reduced-motion preferences; the control passes only if no reading moves more
than 1px. When you cannot run the interface, record the verification as a
follow-up.

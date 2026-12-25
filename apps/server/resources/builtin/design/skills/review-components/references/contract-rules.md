# Component contract rules

Read this file for the base contract rules before writing a component contract
or normalizing another system's component guidance, when a button changes size
between states, and when controls shift sideways as a neighboring label changes width or a trimmed label may shrink a
control's target.

## Project ownership first

Use the project's established design library, documentation, code, tokens,
platform constraints, and decision records before consulting an external design
system. External systems can supply questions and documentation patterns; they
do not establish this project's variants, dimensions, names, behavior, or
organizational model.

Record one source-of-truth declaration:

- authoritative surface;
- location;
- accountable owner;
- contribution or change process;
- deprecation path;
- review trigger.

When the project intentionally shares authority, define which surface owns each
dimension instead of writing only `split`.

In the component-contract report, record the deprecation path, review trigger,
and per-dimension owners in `source_of_truth.deprecation_path`,
`source_of_truth.review_trigger`, and `source_of_truth.authoritative_surfaces`.
Leave a field out when the supplied material does not establish it, and list
the gap in `unknowns`.

## Purpose and selection

A component needs:

- a task or communication purpose;
- conditions for using it;
- conditions for selecting another component;
- priority relative to adjacent actions or information;
- composition rules when repeated or nested.

Do not create a variant only to reproduce a visual difference. A variant should
communicate priority, state, content type, behavior, platform need, or identity.

## Anatomy

For every part record:

- name;
- `required`, `optional`, or `conditional`;
- semantic or interaction role;
- dependency on another part;
- content constraints;
- evidence state.

A part is not optional merely because a design tool property can hide it.
Determine whether the user's task, accessible name, status, or recovery depends
on it.

## State coverage

Define applicable states from behavior rather than from a universal checklist.
For each applicable state record:

- trigger;
- visual change;
- behavioral change;
- accessible representation or announcement;
- exit or recovery path;
- evidence source;
- pass, fail, or unknown.

Pointer hover does not replace focus-visible. Color does not replace text,
shape, semantics, or status messaging when those are required. A disabled state
needs a reason and an alternative path when the user still must complete the
task.

A focus indicator reaches at least 3:1 against each color it touches: the
control's own fill where the ring sits on or directly against the control, and
the surface wherever the ring borders it. A ring drawn outside with an offset
that shows the surface in between is measured against the surface alone. The
indicator stays visible in forced-colors mode: draw it with `outline`, which
forced colors keeps, not `box-shadow`, which forced colors removes. Give a
filled control a border, transparent if the design needs none, so its boundary
also survives forced colors. These are project guardrails, not WCAG
conformance claims; `check-accessibility` owns the WCAG verdicts.

### A button keeps its size across its states

By default, a button has the same width and height in every state: default,
hover, focus-visible, pressed, selected, loading, success, and disabled. A
button that grows or shrinks moves its neighbors, and the next click can land on
the wrong one. Common causes and the lightest fix:

| Cause | Fix |
| --- | --- |
| A spinner is added after the label, or replaces it | Put the spinner in an icon slot the button already has. Without one, center it over the label in the same grid cell and hide the label |
| The label changes: `Copy` to `Copied`, `Follow` to `Following`, `Save` to `Saving…` | Stack every label in one grid cell, so the widest sets the size in each language |
| An icon, check mark, or count appears | Reserve its slot in every state |
| A border appears or thickens | Keep a border of the final width in every state, transparent where it should not show |
| Font weight changes | Keep the weight and show the state another way |

Labels and spinners can share a cell like this:

```css
.button { display: inline-grid; place-items: center; }
.button > * { grid-area: 1 / 1; }
.button .spinner { visibility: hidden; }
.button[aria-busy="true"] .spinner { visibility: visible; }
.button[aria-busy="true"] .label { opacity: 0; }
```

- Hide a label that still names the button with `opacity: 0`. `display: none`
  gives up its width, and both `display: none` and `visibility: hidden` remove
  it from the accessible name. Among stacked labels, hide the inactive ones with
  `visibility: hidden`, so only the current one names the button.
- Hide the spinner by default, not only under `aria-busy="false"`, so a button
  without the attribute never shows both. Mark the spinner `aria-hidden`.
- `aria-busy` does not announce progress. Report it in a status message.
- While loading, ignore repeated activation without dropping keyboard focus.
  Whether a repeat is safe belongs to `verify-action-recovery`.
- Prefer reserved content over a fixed pixel width, which clips a longer
  translation or enlarged text.

These are not defects: a new size after the viewport, container, language, or
text size changes; a full-width button whose box stays the same; and a brief
pressed `transform`, which moves no neighbor and belongs to `review-motion`. A
control designed to expand, such as a search button that opens into a field, is
an exception: record its reason and keep its neighbors still.

Read the button's width and height and its neighbors' positions with
`getBoundingClientRect()` in each state, with the longest supported label. A
difference above `1px` is a defect.

## Content and localization

Test representative content, not only ideal labels:

- shortest and longest supported labels;
- multiple scripts and language expansion;
- multiline wrapping;
- line breaking in each script, including headings and buttons, checked with
  the CJK and mixed-script text rules in `review-visuals`;
- truncation and full-value access;
- empty and missing values;
- helper, error, status, and limit text;
- dates, numbers, currencies, and bidirectional text when relevant.

Write content rules as constraints and examples. Do not silently solve overflow
by reducing text below the accessibility baseline or removing necessary
information.

### Sibling control stability under changing label widths

When controls sit side by side and one label changes length across states—
`Copy` to `Copied`, a toggle's on and off text, a live count, or a longer
translation—the controls next to it must not move sideways. A button also keeps
its own size; see
[A button keeps its size across its states](#a-button-keeps-its-size-across-its-states).
For other labels, use the lightest fix that holds for every supported label:

- an explicit `width` or `min-width` sized to the longest label in every
  supported language, not to the English label;
- `font-variant-numeric: tabular-nums` for counters and other changing
  numbers;
- aligning the row to the edge where the controls people operate repeatedly
  sit, with the changing label at the free end, so only that end moves.

Test the shortest and longest label in each state and language. A fixed width
must not clip or truncate a longer translation; record the label it was sized
for. Container-level size changes are covered by control anchor stability in
`interaction-governance.md`.

## Responsive and input behavior

Record what changes at each project-relevant condition:

- width or container;
- input modality;
- orientation;
- zoom or text enlargement;
- reduced motion;
- contrast or theme preference, including forced colors;
- virtual keyboard or safe area when relevant.

Responsive behavior may change layout, order, density, width, or presentation.
It must preserve the primary task, meaningful order, status, and recovery.

## Semantic color and iconography

Use project semantic token names rather than raw values when a token exists.
Record theme mappings and required contrast separately.

For icons record:

- semantic name and meaning;
- source family;
- style and optical treatment;
- size role and interactive target;
- text alternative or accessible name;
- whether the icon is decorative, supporting, or the sole label.

When an icon and text form one label or control, inspect their optical weight,
baseline, spacing, and state treatment together. Do not force arithmetic equality
when the glyph's visual mass requires optical correction.

Labels in buttons, badges, chips, tabs, and segmented controls are trimmed with
`text-box-trim` by default. Record the trim in the component contract so every
instance shares it. Trimming reduces the control's intrinsic height. Keep the interactive
target size with an explicit `min-height` and `min-width`, and center the label
with flex alignment rather than relying on the line box. Trimming does not
apply through a flex container, so set it on the label element inside the
control, not on the control itself. Check wrapped labels
too: trimming removes space only above the first line and below the last, so
the label's line height must still keep wrapped lines readable. The optical
rules themselves belong to `review-visuals`. When `review-visuals` is not
installed, record the optical check as a follow-up.

Do not copy another system's color scale, icon grid, stroke, or dimensions as a
universal rule. Use its documentation structure only when it helps the project
state its own contract.

## Design-code parity

Use these statuses per inspected surface:

- `aligned`;
- `drift`;
- `unknown`;
- `not-inspected`.

Compare behavior and content, not only visual similarity. Examples of material
drift include:

- design has a loading state but code does not;
- documentation allows an icon-only action but accessible naming is undefined;
- code exposes a variant absent from documentation;
- live usage overrides tokens or composition rules;
- design and code disagree on required or optional anatomy;
- responsive order differs and changes meaning;
- design presents one primary action while code gives multiple actions equal
  prominence;
- an overflow policy exists in documentation but live usage hides a required
  action through a different path.

## Exceptions and identity anchors

Consistency is a shared default, not a ban on authorship or brand expression.
Keep a distinctive choice when it has a supported identity, content, or task
role and does not break interaction or accessibility.

Every exception needs:

- decision;
- evidence-backed reason;
- task, brand, or identity value;
- owner;
- status;
- review trigger, such as a new theme, platform, component version, or repeated
  exception.

Repeated exceptions are evidence that the contract or token system may need
revision.

## Recommendation order

Prefer:

1. restore missing behavior, meaning, feedback, access, or recovery;
2. correct misleading affordances and essential action discoverability;
3. align required states across design, documentation, and code;
4. resolve content and responsive failures;
5. establish action priority within each real decision context;
6. map raw values to existing semantic tokens;
7. remove unnecessary grouping layers and consolidate variants with no distinct
   role;
8. document lifecycle, migration, ownership, and justified exceptions;
9. deprecate obsolete APIs or visual variants through a bounded migration path.

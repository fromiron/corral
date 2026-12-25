# Structured reports

Read this file before writing a component-contract or interaction-governance
JSON report, or when interpreting a validator's result. A review delivered in
prose does not need it. The evidence rules and hard gates in `SKILL.md` apply
either way.

## Runtime checks and names

The base validator rejects a pass on runtime behavior that rests on `inferred`
evidence, and a control anchor stability pass that is not `measured`. It finds
those records in two ways; the stricter one wins:

- **By name.** Every `responsive_behavior` record counts as reflow. In `states`
  and `accessibility`, it recognizes English words with common endings:
  keyboard, focus, refocus, autofocus, tab order, tabbing, reading order,
  escape, Esc, reflow, zoom, resize, text spacing, motion, screen reader,
  VoiceOver, NVDA, JAWS, TalkBack, assistive, status, live region, announce,
  and anchor stability. The match is best effort, so name runtime checks
  plainly, for example `keyboard-focus`, `reflow`, `reduced-motion`,
  `assistive-technology`, or `control-anchor-stability`.
- **By `check_type`.** Set it to `runtime`, `static`, or
  `control-anchor-stability` on any record in `states`, `accessibility`, or
  `responsive_behavior` whose name has none of those words, such as
  `키보드 포커스`, `キーボードフォーカス`, `Clavier`, or `WCAG 2.4.7`.

A pass on `inferred` evidence gets an `unclassified` blocker until `check_type`
is declared when its name has none of those words. In `accessibility` this
applies to every such name, English ones included: declare `static` for a check
the source alone can settle, such as an accessible name. In `states` it applies
only to a name with no letters or with letters outside ASCII. Declaring `static`
never loosens a name the validator recognizes as runtime.

The validator does not detect the language, so two cases are left to the author:

- a runtime state named in another language with ASCII letters, such as
  `Clavier`;
- a control anchor stability check whose name is not in English, which passes on
  `observed` evidence like any other runtime check.

Set `check_type` on both.

## Parity records

`evidence_state` is optional on a parity record, but an absent value counts as
`unknown`. A required `aligned` surface without it blocks a mechanical
release-ready result, and `aligned` on `unknown` evidence is a report error.
`observed`, `measured`, and `inferred` are accepted.

## Mock behavior shown as live

Record it as `drift` on the required parity surface that presents the mock,
usually `documentation` or `live`, or as a failing required accessibility check
when the mock misstates state or status to assistive technology. Either record
then blocks like any other required failure.

## Exit codes

Both validators exit 0 when the report is valid with no blocker, 1 when it is
valid but a blocker remains, and 2 when the report is invalid or cannot be
read. Read the result fields, not only the exit code.

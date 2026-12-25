# Structured motion inventory

Read this file before writing a motion inventory or when interpreting the
result of `validate_motion_inventory.py`. A timing-only request or a small
review delivered in prose does not need it.

## Scroll hijacking

Set `hijacks_scroll` to `true` for a pattern that takes over wheel, touch, or
keyboard scrolling; the validator fails it unless the decision is `replace` or
`remove`. Set it to `false` when the pattern does not take over scrolling.

Only this field decides the gate, because words cannot tell "scroll hijacking"
from "without scroll hijacking". When a retained pattern's trigger or purpose
names it, for example "scroll hijacking", "scroll-jacking",
"스크롤 하이재킹", or "スクロールジャック", an inventory without the field is
invalid. A retained pattern that only mentions scroll, wheel, or swipe input
gets a warning and holds `motion_gates_ready`. The word search is best effort
and does not replace the field.

## Pause, stop, or hide

For WCAG 2.2.2, record `starts_automatically`, `lasts_more_than_five_seconds`,
`parallel_with_other_content`, and `pause_stop_or_hide` on motion that may
play without a request. The fields describe the artifact as inspected, not the
planned fix: record `pause_stop_or_hide` as `true` only when the control
already exists. A retained pattern with the first three `true` and
`pause_stop_or_hide` `false` fails, unless it is essential and states why in
`essential_reason`. When only some of the fields are declared, none of the
three conditions is `false`, and `pause_stop_or_hide` is not `true`, the
validator warns that the gate cannot be checked, unless the pattern is
essential with an `essential_reason`.

## Reading the result

The validator reports `motion_gates_ready` and lists in `unverified_patterns`
each retained pattern whose reduced-motion behavior lacks `observed` or
`measured` evidence, that may hijack scrolling without declaring
`hijacks_scroll`, or whose 2.2.2 fields are incomplete. The flag covers only
what the inventory declares: it checks pause, stop, or hide only through those
four fields and does not check flashing, as the result's `note` says. An empty
inventory is valid, but the validator warns and does not report readiness,
because it cannot tell a static artifact from an unreviewed one; say in the
report that the artifact is static.

The validator exits 0 when the inventory has no error and no hard failure, 1
when a hard failure remains, and 2 when the inventory is invalid or cannot be
read. `valid` is `false` for a hard failure or an invalid inventory; an
unreadable file produces no result. `motion_gates_ready` does not change the
exit code, so read it from the result.

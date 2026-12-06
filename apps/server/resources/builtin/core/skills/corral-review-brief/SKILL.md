---
name: corral-review-brief
description: "Assembles a proportional Proof Brief for a finished change, keeping the blocks that let a reviewer decide in about a minute and leaving out the rest. Use when handing a Corral change to a person for review, writing a pull request's evidence or summarizing what a Proof Brief shows."
license: MIT
compatibility: "Designed for Corral."
---

The reviewer decides from the brief. Lead with what changed and the latest review verdict, then the blocks that bear on the decision, then what was not checked.
The host assembles `criteria_matrix`, `checks_compare` and `visual_compare` from its own records. Do not restate or re-derive them; point to the row that matters, such as a criterion with a required finding, a check that newly fails or a capture that changed.
Match the blocks to the change:
- Behavior or logic: `criteria_matrix` and `checks_compare`. Add `metric_compare` only when a criterion names a number (latency, size, count) and a registered check measured it.
- Interface: add `visual_compare` from the registered scenario, and say in words what differs.
- Refactor or moved code: `diagram_diff` of the touched modules with file bindings, and `checks_compare` to show that behavior held.
- Performance: `metric_compare` from measured runs, base and head on the same machine and input. Never a single estimate.
- Documentation or copy: no visual blocks. Quote the changed lines.
Follow the corral-visual-blocks skill for the schema and provenance of `data_chart`, `metric_compare` and `diagram_diff`.
Every block shows its source. Do not present an agent summary as observed, a stale result as current or an unavailable comparison as a pass. Name newly failing, not run and stale items plainly.
Leave out a block that repeats another, unchanged rows the reviewer does not need, and decoration. A one-line fix gets one or two blocks.

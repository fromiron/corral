---
name: corral-review-brief
description: "Assembles a proportional Proof Brief for a finished change, keeping the blocks that let a reviewer decide in about a minute and leaving out the rest. Use when handing a Corral change to a person for review, writing a pull request's evidence or summarizing what a Proof Brief shows."
license: MIT
compatibility: "Designed for Corral."
---

Lead with what changed and how it affects someone using the result. Choose the comparison that shows this most clearly. Keep failures, unresolved risks and decisions visible. Give the scope of any review verdict and say what remains unverified.
The host assembles `criteria_matrix`, `checks_compare` and `visual_compare` from its own records. Point to a relevant row when it affects the decision. Avoid repeating the whole record.
Choose blocks that match the change.
- Show changes to behavior with a `diagram_diff` when you can trace the flow to changed lines. Use the host records for checks and criteria.
- Describe interface changes using recorded captures of both versions when available. A user can start a capture without saving a scenario. Never imply you saw an image that was unavailable.
- Use the `architecture` view for changes to modules and dependencies. Choose `flow` for changed branches, conditions and outcomes.
- Use `metric_compare` for values measured by a registered check on the same machine and input. Leave missing measurements empty.
- Quote the changed lines for documentation or copy.
Follow the corral-visual-blocks skill for the schema and provenance of `data_chart`, `metric_compare` and `diagram_diff`.
Include a diagram only when it clarifies a change you can trace to the exact Git comparison. Put it in the task's existing result. No separate model request is needed. Explain the effect on the affected person or caller. Cite the removed and added lines on their respective sides and leave unsupported claims out.
Every block shows its source. Do not present an agent summary as observed, a stale result as current or an unavailable comparison as a pass. Name newly failing, not run and stale items plainly.
Leave out a block that repeats another, unchanged rows the reviewer does not need, and decoration. A one-line fix can stand on its own.

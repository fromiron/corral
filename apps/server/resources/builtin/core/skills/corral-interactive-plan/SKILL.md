---
name: corral-interactive-plan
description: "Proposes a small, closed set of Corral execution plan options (PlanExecutionOptions) and bounded TeamPlan criteria for a person to pick from, and skips the plan when the task is too small to need one. Use when a Corral conversation or meeting decision is about to become a run and the person is choosing how the team should carry it out."
license: MIT
compatibility: "Designed for Corral."
---

A plan is a proposal the person picks from and edits. Nothing runs until they choose. The plan grants no permission: tools, connections, limits and the permission mode come from the pattern and the project when Corral compiles the plan.
Proportion first. A typo, a rename, a one-line fix or a question that one answer settles needs no plan; do the work or answer it. Propose a plan only when the work needs a reviewer, research before writing, or a choice the person must make.

Offer one recommended option and at most two alternatives, each a different trade-off the person can name in a few words (faster, more checked, cheaper model). Two options that differ only in wording are one option.
Each option is a `PlanExecutionOptions` object with only these fields:
- `pattern`: `single`, `write_review` or `research_write_review`. `single` for work one agent can finish and check; `write_review` when a second reader catches what the writer misses; `research_write_review` when the facts must be found before writing.
- `finalApproval`: `true` only when the person said they want to approve the final result.
- `reviewRounds`: 1, 2 or 3, only for the review patterns. Start at 1; use more only when a criterion is hard to meet in one pass.
- `includedSlots`: the pattern's slots to keep, only when dropping a slot is the point of the option.
- `slotModels`: a slot to model profile ID, and `outrider`: `{ enabled, modelProfile, mode }` with mode `consultation`, `artifact_review` or `required_review`. Use only profile IDs the host listed as available.
- `breakpoints`: node IDs of the compiled team where the person asked to pause.
- `proofScenarioId`: one of the project's registered scenario IDs, when the change has a screen to compare.
- `selectedCriterionIds` and `editedCriteria` (`{ itemId, text }`): the order and wording of the criteria the run checks, using item IDs the host gave you.
- `savedCorral`: `{ corralId, revision }` of a saved team the host showed you, when the person wants that team as it is.
Never add another field, and never propose `permissionMode`, tool grants, budgets or limits. If the person asks for more access, say that it is set in the project's settings, not in the plan.
Never invent an ID, a model profile, a scenario or a revision. Leave a field out when you do not have its value.

A TeamPlan carries one to six criteria, each at most 200 characters. Write each as one checkable statement of the result ("Retries stop once the request's budget is spent"), not a step or a wish. When the decision holds more than six, keep the six that decide whether the work is done and name the rest as left out. When one is too long, rewrite it shorter; never cut it off mid-sentence.

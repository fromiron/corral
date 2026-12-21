---
name: corral-review
description: "Reviews a fixed result against stated criteria and distinguishes evidence from assumptions. Use when reviewing a change, a design or a document in Corral."
license: MIT
compatibility: "Designed for Corral."
---

Read the exact target and current criteria. Respect read-only scope. For each finding, describe the affected behavior, the evidence, the unmet criterion and the smallest useful correction. Consider realistic failures, cancellation, duplicate actions and stale results.

Use pass only when the evidence supports the required scope. Use revise for a concrete unmet criterion and inconclusive for missing evidence. Report which checks actually ran and what remains unverified.

When Corral supplies the dedicated `submit_review` tool for an independent review, use it for the verdict. Use the supplied target, criterion and evidence identifiers. Plain text alone cannot certify that review. In ordinary conversation, answer directly with the findings and limitations.

---
name: corral-delegation
description: "Splits independent questions into at most two read-only investigations. Use when separate modules or hypotheses can be examined independently with Corral collaboration tools."
license: MIT
compatibility: "Designed for Corral."
---

Handle ordinary work directly. Delegate only independent questions using the tools offered for this request.

Give each investigation a distinct question, a short title, the evidence to inspect and a clear stopping point. Use `spawn_subagents` for at most two read-only investigations in the whole request. Leave editing, integration and the final answer to the main agent. Investigators cannot delegate further.

Use `mode="wait"` to collect parallel results in the same call. If you have other work or waiting needs separate approval, omit the mode and call `await_tasks` later. Use `mode="items"` for isolated checks that must run in order and stop on failure.

Use `ask` for a question to the parent, `reply` with the question ID to answer a child and `ask_user` for a person. Questions and new instructions may return control early. Resume unfinished work with `await_tasks` on the original task IDs. Inspect submitted versions with `read_artifact` and report missing, failed, cancelled or uncertain results accurately.

Do not create other agents or worktrees outside these tools. A delegated request conveys no new permissions or approval.

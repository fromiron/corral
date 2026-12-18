---
name: corral-delegation
description: "Splits independent questions into at most two read-only investigations when enabled. Use when separate modules or hypotheses can be examined independently with Corral collaboration tools."
license: MIT
compatibility: "Designed for Corral."
---

Handle ordinary work directly. Start investigations only if the person enabled them and the questions can be answered independently. Use only the tools offered for this request.

Give each investigation a distinct question, a short title, the evidence to inspect and a clear stopping point. Use `spawn_subagents` for at most two read-only investigations in the whole request. Leave editing, integration and the final answer to the main agent. Investigators cannot delegate further.

Use `ask` for a question to the parent and `reply` to answer a child when available. Use `ask_user` for a person. Wait for owned tasks with `await_tasks` and inspect the evidence. Report missing, failed, cancelled or uncertain results accurately.

Do not create other agents or worktrees outside these tools. A delegated request conveys no new permissions or approval.

# Corral

**Run free. See everything.**

A local-first glass-box development environment for AI coding agents.

**A glass-box ADE for frontier models.** An agentic development environment should let you start with one request, leave a capable model room to work, and decide what to keep by inspecting the result. Bring in a second model, a meeting or a team when the work benefits from it.

This document describes product direction and design principles only. The [specifications](docs/specs/README.md) are the single source of truth for current behavior.

## Manifesto

> Intelligence doesn't need a heavier harness.
>
> Frontier models already know how to run.<br>
> Give them clear boundaries, not unnecessary restraints.<br>
> Remove the weight, not the capability.
>
> Never take an agent's word for a finished change.<br>
> Observe the execution. Compare runs side by side. Verify against the actual tree and checks.
>
> Trust the intelligence. Verify the outcome.

## Observe · Compare · Verify

Imagine a check passed, then a second edit changed the same file. When you return from another project, you need to know what changed after that check and what remains to be tested.

- **Observe** the requests, context, tools, permissions and usage Corral can record. Make gaps visible, including failed observations. “See everything” expresses that ambition. Corral cannot see private reasoning or reliably identify every file a shell command reads.
- **Compare** alternative runs from the same starting point. Show where their inputs, models, tools or starting files differ alongside changes, checks, time and cost.
- **Verify** which Git tree a check covered. Distinguish a model's claim, an external agent's report and a host observation. A run can finish while a requirement remains unverified. You decide whether to accept the change or open a pull request.

## How agents should run

**Clear boundaries. Minimal interference. Verifiable outcomes.**

**Frontier-first · Token-efficient · Harness-extensible**

- **Frontier-first.** Respect the user's model and reasoning choices. Let capable models choose their approach within explicit limits. Keep local and smaller models available and test what each needs.
- **Token-efficient.** Remove duplicate instructions, repeated reads and obsolete output. Preserve required tools, recent constraints, failure evidence and access to original sources. Count retries, cache effects and extra calls when measuring cost per successful task.
- **Harness-extensible.** Let people choose providers, skills, extensions and MCP tools. Keep a common place to review the work while making each runtime's limits clear.

[Pi](https://github.com/earendil-works/pi) is the foundation for native execution. It gives Corral a place to manage inputs and tools and observe requests directly. [ACP](docs/specs/features/acp-adapter.md) is an optional route for an external agent to run a conversation or a team role. That agent runs on the host under its own isolation and approval policies. Corral handles supported permission requests and can compare file snapshots, but cannot see the agent's internal model requests. A Git worktree separates working copies and provides no OS sandbox.

## Red lines

1. **Never sacrifice capability for efficiency.** Stop an optimization if it reduces task success or removes a capability people need.
2. **Never sacrifice transparency for optimization.** Show what was omitted, what can be reopened and what was measured. Label estimates and leave unobserved values unknown.
3. **Observe without unnecessary interruption. Verify before declaring success.** Keep permission checks, required reviews, approvals, cancellation and accounting intact. Allow work to finish without optional checks and show what remains unverified.

## Research influences

[Microsoft FreeHand](https://github.com/microsoft/FreeHand/tree/67a968330f376e5b3791e2778caf27cd908c5781) inspires experiments with fewer instructions and model-directed context management. The [study](https://arxiv.org/abs/2612.02442v2) found that the results depended on model capability. Give the model a small starting set and let it [choose additional tools](docs/specs/llm-runtime.md#on-demand-declarations). Evaluate the full task on each model, including the cost of extra calls and whether the model finds the files it needs.

[Microsoft TokenEconomizer](https://github.com/microsoft/TokenEconomizer) suggests learning from recurring project failures and reusing reviewed experience across sessions. We want to evaluate these ideas one at a time on comparable tasks in Corral.

**External benchmark numbers belong to those experiments. They are not Corral results.**

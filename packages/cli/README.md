# Corral CLI

In the [desktop app](../../apps/desktop/README.md), choose **Settings → About → Add to PATH**. Open a new terminal and run `corral --help`. If another program owns that name, Corral reports a conflict. The npm package named `corral` is unrelated.

## Try it from source

Follow [Build from source](../../README.md#build-from-source), then use `pnpm corral` in place of `corral` from the repository root.

```sh
pnpm corral --help
pnpm corral exec --text "Explain the project" --demo --json
pnpm corral exec --text "/plan Find the cause of this failure" --demo
```

Use `--demo` for simulated responses. Without it, model-backed commands can call [connected providers](../../docs/guides/models.md) and incur charges.

## Choose a workspace and request

Pass `--workspace <dir>` to use a workspace other than the current directory. Run history lives in `.corral-state/`. Shared project settings live in `.corral/`.

- `corral dev [--demo] [--port <number>]` serves Studio on loopback. It tries port 4317, then an available port. An explicit port must be free. Open the printed bootstrap link and keep it private.
- `corral run --text <brief> [--watch] [--demo]` starts its own server. With `--watch` in an interactive terminal, enter `approve <id>` or `reject <id>` for a pending approval.
- `corral exec --text <brief> [--json] [--demo]` uses Studio in the selected workspace when available. Pass `--studio <bootstrap-link>` to specify that workspace’s loopback server.

For a new request, pass either `--text <brief>` or `--input <file>`. Start a request with `/plan` to ask for a plan. Use `--session <id>` to target a conversation.

### Select a model

For live requests, `run` and `exec` use the first applicable choice in this order.

1. The named profile ID or connected model ID passed with `--model-profile <id>`.
2. The choice saved in the conversation specified by `--session`.
3. The workspace default for new conversations.
4. The `model-a` profile, if configured.
5. The only ready model.

If several models are ready and no choice applies, the CLI lists the exact `--model-profile` options before starting work. If none are ready, [connect a provider](../../docs/guides/models.md) in **Settings → Models → Connections**.

When the CLI uses a saved choice, it keeps the saved reasoning and external agent settings. Passing `--model-profile` selects a model independently of that choice.

Use `--effort <level>` to override the reasoning level for one request. For a saved ACP model, the level must match a reasoning value the agent reported for that model. If the CLI cannot confirm support, it stops before starting a run. Neither flag changes your saved settings.

### Conversation goals

Set a goal with `corral exec --text "/goal <criteria>"`. This uses the same model selection rules and succeeds only if the goal is met and any required follow-up work completes. Read it with `corral exec --session <id> --goal` or `corral exec --session <id> --text "/goal"`. Clear it with `corral exec --session <id> --text "/goal clear"`. You can read or clear a goal without a model connection. Goal commands return JSON.

## Waiting for input

`exec --answers <file>` accepts a JSON array of up to 100 entries with `key`, `schemaHash` and `answers`. A valid answer must match the current question and arrive before its deadline. The file cannot grant approvals.

When a person is needed, `exec` exits with code 3. If Studio is connected, open the printed run URL and respond there to continue. Standalone execution cancels a pending approval and reports an unanswered question as `needs_input`. A standalone goal stops when it needs a person. Open Studio for that workspace before retrying.

| Command | Exit codes for scripts |
| --- | --- |
| `run` | 0 on success, 130 on cancellation, 1 on failure. |
| `exec` | 0 on success, 3 for human input, 1 for other unsuccessful results including an ordinary run cancelled in progress. An abort before execution or while monitoring a goal can return 130. |
| `status <run-id>` | 0 when the read succeeds, even if the run failed. |
| `status <run-id> --wait` | 0 on success, 1 on an unsuccessful terminal result, 3 for human input, 4 when still running at timeout, 130 if the wait is interrupted. `--timeout <seconds>` accepts 1–86400 and defaults to 600. |

## Inspect runs and projects

| Command after `corral` | Use |
| --- | --- |
| `runs [--session <id>] [--status <status>] [--limit <n>] [--json]` | List recent runs, newest first. The default is 20 and the maximum is 100. |
| `status <run-id> [--wait] [--json]` | Read status and check verdicts. |
| `proof <run-id> [--db <path>] [--json]` | Read the recorded public [Proof Brief](../../docs/specs/features/proof-brief.md). |
| `inspect <run-id>` or `inspect --archive <file>` | Print a local run or open an [exported archive](../../docs/specs/api-contract.md). |
| `export <run-id> [--redact \| --private] [--out <file>]` | Redact by default. `--private` can include transcript content. `--out` requires a new file. |
| `config inspect <dir> [--json]` | Inspect shared configuration and get the current hash. |
| `verify <dir> --list` | Review commands before using `verify <dir> --check <id> --trust-hash <hash>`. It executes the registered command in that directory. Review dynamic invocations in Studio. |
| `eval list <dir> [--json]` | List saved regression cases. |
| `eval <suite.json> [--demo] [--out <file>]` | Run a [comparison suite](../../docs/guides/evaluation.md) independently of Studio. |
| `local-ai install\|status [--data-dir <dir>]` | Download the local AI bundle or check its status. |

## Read runs from another agent

`corral mcp` serves MCP over stdio. In the desktop app, **Settings → About → Connect other agents** copies a command with the workspace filled in. For Claude Code, use the installed CLI and the workspace’s absolute path.

```sh
claude mcp add corral -- corral mcp --workspace /path/to/workspace
```

`list_runs`, `run_status` and `run_brief` return statuses, check verdicts and public evidence. They omit request and answer text, titles and check output. Reads keep working when Studio closes or restarts. While it is open, run listings and status results can include links.

## Hand work to Corral from another agent

Open Studio for the same workspace. Work uses the project’s model and permissions. A person handles questions and approvals in Studio.

1. Call `start_work` once. It opens a conversation in a new Git worktree from the project’s last commit. It excludes uncommitted source changes and leaves its own changes uncommitted unless asked to commit. Pass `projectId` to choose a project or `sessionId` to queue a follow-up. Without either ID, the MCP server looks for a linked project folder containing its working directory after resolving symlinks. A folder on another Windows drive cannot match.
2. Use the returned `workId` with `work_status` for the status, verdicts, branch and eventual answer, or `stop_work` to stop it. These tools only operate on work the agent started. `work_status` and `run_status` can wait up to 50 seconds per call.
3. Use `run_checks` to run registered checks in a conversation’s working copy. If `done` is false, pass the returned `checkRunId` to keep waiting without launching the checks again.

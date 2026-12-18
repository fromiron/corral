# Corral CLI

The `corral` command starts Studio, runs requests with optional playbooks, and reads saved runs and checks. The [desktop app](../../apps/desktop/README.md) includes the CLI. Choose **Settings → About → Add to PATH**, open a new terminal and run `corral --help`. If another program owns that name, Corral reports the conflict. The npm package named `corral` is an unrelated project.

## Try it from source

Follow [Build from source](../../README.md#build-from-source) to install the dependencies. From the repository root, use `pnpm corral` in place of `corral`.

```sh
pnpm corral --help
pnpm corral exec --text "Explain the project" --demo --json
pnpm corral exec --text "Find the cause of this failure" --playbook investigate --demo
```

For model-backed commands, `--demo` selects simulated agents. Without it, a run can call [connected models](../../docs/guides/models.md) and incur charges.

## Choose a workspace and request

Commands that use a workspace default to the current directory. Pass `--workspace <dir>` to select another one. Run history lives in that workspace’s `.corral-state/` folder. Shared project settings use `.corral/`.

Use `--text <brief>` for inline text or `--input <file>` to read a request from a file. Both `exec` and `run` start with a single assistant. Add `--playbook fix-bug`, `--playbook review-changes` or `--playbook investigate` to apply instructions to this request. Override the model or reasoning level with `--model-profile <id>` and `--effort <level>`. Pass `--session <id>` to target a specific conversation.

Set a conversation goal with `corral exec --text "/goal <criteria>"`. Use `--session <id> --text "/goal"` to read it, or `--session <id> --text "/goal clear"` to clear it.

| Command | What it does |
| --- | --- |
| `dev [--demo]` | Starts Studio and its local server. Open the printed link and keep it private. The default port is 4317. |
| `run --text <brief> [--watch] [--demo]` | Runs a request on a local server. In an interactive terminal with `--watch`, enter `approve <id>` or `reject <id>` for a pending approval. |
| `exec --text <brief> [--answers <file>] [--json] [--demo]` | Runs once using Studio in the same workspace when available. See [Waiting for input](#waiting-for-input). |
| `inspect <run-id>` or `inspect --archive <file>` | Prints a saved run or reads an exported JSON archive. |
| `export <run-id> [--redact \| --private] [--out <file>]` | Writes a redacted archive by default. `--private` can include transcript content. `--out` requires a new file. |
| `proof <run-id> --db <path> [--json]` | Reads the recorded public Brief from a Corral database. |
| `config inspect <dir> [--json]` | Inspects shared project configuration and reports its hash. |
| `verify <dir> --list` | Lists registered checks and their commands. Review them before using `verify <dir> --check <id> --trust-hash <hash>`, which runs the selected command in that directory. |
| `eval list <dir>` | Lists saved regression cases. |
| `eval <suite.json> [--demo] [--out <file>]` | Runs a [comparison suite](../../docs/guides/evaluation.md) independently of Studio. |
| `local-ai install\|status [--data-dir <dir>]` | Installs the local AI bundle or reports its status. |

## Waiting for input

`corral exec` looks for Studio in the selected workspace. You can also specify that workspace’s loopback server with `--studio <bootstrap-link>`. Treat this link as a credential.

An `exec` command exits with code 0 on success, 1 on failure or 3 when the run needs a person.

- **Connected to Studio.** Open the run URL that the command prints and answer in Studio to continue the same run.
- **Standalone.** A pending approval cancels the run. An unanswered question returns `needs_input`. Start Studio for the same workspace before trying again.

# Corral CLI

The `corral` command checks and runs Corral definitions and starts a local server without the desktop app. It runs from a source checkout only: it is not published to npm, and the npm package named `corral` is an unrelated project.

From the repository root, after `pnpm install` (see [Build from source](../../README.md#build-from-source)):

```sh
pnpm corral --help
pnpm corral validate examples/research-team.corral.json
```

| Command | What it does |
|---|---|
| `dev [--demo]` | Starts the local server and Studio and prints the link to open. The default port is 4317 (`--port`) |
| `validate <file>` | Compiles a definition and prints `Corral is valid.` or its diagnostic codes. Runs nothing |
| `run <file> [--input <brief>] [--watch] [--demo]` | Starts a run on a local server and follows it. With `--watch`, type `approve <id>` or `reject <id>` to answer a pending approval |
| `exec <file\|auto> [--input <brief>] [--answers <file>] [--json] [--demo]` | Runs a definition once without Studio. A run that needs a person to approve is cancelled |
| `inspect <run-id>`, `inspect --archive <file>` | Prints a stored run, or an exported archive, as JSON |
| `export <run-id> [--redact \| --private]` | Prints a run as a JSON archive that `inspect --archive` reads |
| `local-ai install\|status [--data-dir <dir>]` | Installs the local AI bundle, or reports whether it is installed |
| `eval <suite.json> [--demo] [--out <file>]` | Runs a comparison suite; see [comparison experiments](../../docs/guides/evaluation.md) |

`--demo` uses simulated agents and calls no model. Without it, runs use the models connected as described in [Model connections](../../docs/guides/models.md). `--workspace <dir>` picks the project folder (default: the current directory); runs are stored in its `.corral/` folder.

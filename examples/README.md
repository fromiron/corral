# Examples

Use the [Corral CLI](../packages/cli/README.md) from the repository root. All three examples use simulated responses.

```sh
pnpm corral exec --text "Explain the current error" --demo
pnpm corral exec --text "Find the cause of the error" --playbook investigate --demo --json
pnpm corral eval examples/eval/suite.json --demo --out report.json
```

The first command sends a plain request. The second applies a built-in playbook to one request. The third compares a plain request and a draft playbook on the same two briefs using the same model profile. Edit the instructions in [the suite](eval/suite.json) to try a different approach.

| File | Purpose |
| --- | --- |
| `commands.json` | Independent examples of command payloads. Each one requires a valid execution, revision and permission state. |
| `review-pass.json`, `review-revise.json` | Example review results for tests. |
| `eval/suite.json` | Two variants for a [comparison experiment](../docs/guides/evaluation.md). |
| `eval/coding-tools.json` | Deterministic editing fixtures for the coding tools comparison. |

Keep credentials out of these files. The server resolves each [model profile](../docs/guides/models.md). Omitting `--demo` can incur provider charges.

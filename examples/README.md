# Examples

These files are sample Corral definitions and command shapes. Check or run them from a source checkout with the [Corral CLI](../packages/cli/README.md):

```sh
pnpm corral validate examples/research-team.corral.json        # prints "Corral is valid."
pnpm corral exec examples/research-brief.corral.json --demo    # runs with simulated agents
```

`validate` compiles a definition and reports its diagnostic codes; it runs nothing. `--demo` uses simulated agents and calls no model.

| File | What it is |
|---|---|
| `research-team.corral.json` | A research, writing and review team with a review loop and a final approval |
| `research-brief.corral.json` | A smaller research team with a delegated helper and a responder the writer can ask; no approval |
| `commands.json` | Ten standalone examples of command shapes |
| `review-pass.json`, `review-revise.json` | Review results used as fixtures, not real model evaluations |
| `eval/` | Definitions and suites for [comparison experiments](../docs/guides/evaluation.md) |

## `research-team.corral.json`

Control flow: Research → Loop(Writer → Reviewer → Decision) → Approval → Output.

Dynamic relations: Research delegates to Helper, Writer asks Responder, and Responder delegates to Helper. Responder may use the same role as Research, but it is a separate callable node, so a later settings patch targets each one separately. Callable nodes do not run automatically in control-graph order.

The review Decision's `revise` connects to Loop.repeat and `pass` to Loop.exit. The draft that leaves through Loop.next is the Writer's submission from the last iteration that passed. Rejecting the Approval is the run's built-in outcome for a user rejection and does not connect to Output. A review result of `inconclusive` is a built-in outcome that stops for the user to check.

Because of the Approval, `corral exec` cannot finish this team on its own: it cancels the run and says a person must decide. Run it in Studio or with `corral run --watch` instead.

## `commands.json`

Each command is a standalone example of a command's shape. Running all ten in order does not mean all ten succeed: each needs its target instance, revision and approval state in place first. Passing the schema does not prove those preconditions.

## Model profiles

Every model profile here is a placeholder name. Real model names and keys never go in these files; the server's model registry resolves each profile. See [Model connections](../docs/guides/models.md).

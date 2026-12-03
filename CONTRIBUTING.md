# Contributing to Corral

This page is for people who change Corral's code or documents. It covers setup, the order of work and the checks a change must pass.

## Set up

1. Install the tools in [Build from source](README.md#build-from-source): Node from `.node-version`, pnpm, and on Linux the build tools `node-pty` needs.
2. Clone the repository and run `pnpm install --frozen-lockfile`.
3. Run `pnpm dev` for Studio with simulated agents, or `pnpm dev --live` to call the models you connect. [Model connections](docs/guides/models.md) explains how to connect one.

## Work spec-first

The specs in [`docs/specs`](docs/specs/README.md) define how the product behaves. A change that alters behavior follows this order:

1. Change the spec.
2. Write a test that fails without the change.
3. Implement until the test passes.

When a spec and the code disagree, say so in the issue or pull request rather than editing either to match. [AGENTS.md](AGENTS.md) holds the full working rules for changes to Corral.

## Check your change

Run the checks in [Checks](README.md#checks) that apply to it. At minimum run `pnpm lint`, `pnpm typecheck` and the tests for the packages you touched. [Testing](docs/guides/testing.md) says which tests and browser checks to run when. No check calls a paid model or search; live provider tests run only when someone starts them on purpose.

## Open a pull request

Branch from `develop` and open the pull request against `develop`. Describe the spec you changed, the test that failed first, and anything you could not verify.

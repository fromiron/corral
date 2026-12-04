# Contributing to Corral

This page is for people who report problems with Corral or change its code or documents. It covers issues, setup, the order of work, the checks a change must pass and how a pull request is merged.

Corral is in alpha, so behavior and stored data can change between versions. Most specs, and the testing and release guides, are written in Korean; machine translation is fine for reading them. Write issues and pull requests in English or Korean.

## Report a bug or suggest a feature

Search the [open issues](https://github.com/fromiron/corral/issues) first: a comment on an existing issue helps more than a duplicate. Otherwise open an issue with the **Bug report** or **Feature request** form.

- A bug report needs the version, how you run Corral, and steps that start from a screen anyone can reach.
- A feature request starts from the problem you have, not from the solution.
- Issues are public. Leave out API keys, tokens, local paths and conversation text.

Open an issue before a pull request that changes how the product behaves, so the behavior is agreed before the spec and the code change. Typos, broken links and small bug fixes can go straight to a pull request.

## Report a security vulnerability

Do not open a public issue for a vulnerability. Report it privately through [GitHub's vulnerability reporting](https://github.com/fromiron/corral/security/advisories/new) (**Security → Report a vulnerability**), where only you and the maintainers see it. Include the version, how you run Corral and the steps that show the problem.

## Set up

1. Install the tools in [Build from source](README.md#build-from-source): Node from `.node-version`, pnpm, and on Linux the build tools `node-pty` needs.
2. Clone the repository and run `pnpm install --frozen-lockfile`.
3. Run `pnpm dev` for Studio with simulated agents, or `pnpm dev --live` to call the models you connect. [Model connections](docs/guides/models.md) explains how to connect one.

## Work spec-first

The specs in [`docs/specs`](docs/specs/README.md) define how the product behaves. A change that alters behavior follows this order:

1. Change the spec.
2. Write a test that fails without the change.
3. Implement until the test passes.

When a spec and the code disagree, say so in the issue or pull request rather than editing either to match.

UI text goes in both message catalogs, [English](packages/react/src/messages/en.json) and [Korean](packages/react/src/messages/ko.json); a test checks that they have the same keys. [AGENTS.md](AGENTS.md) holds the full working rules for changes to Corral, including design and new dependencies.

## Work with a coding agent

[AGENTS.md](AGENTS.md) is also the instruction file for coding agents in this repository. Claude Code reads it through `CLAUDE.md`, and agents that support `AGENTS.md` read it directly. You answer for an agent's change as if you had written it: read its diff and run the checks yourself before you open a pull request.

## Check your change

Run the checks in [Checks](README.md#checks) that apply to it. At minimum run `pnpm lint`, `pnpm typecheck` and the tests for the packages you touched. [Testing](docs/guides/testing.md) says which tests and browser checks to run when. No check calls a paid model or search; live provider tests run only when someone starts them on purpose.

List the commands you ran and what they showed in the pull request.

## Branches and commits

- Branch from `develop` and name the branch for the kind of change, such as `fix/…`, `docs/…` or `ci/…`.
- Write the commit subject as what is true after the change, with a scope if it helps: `fix(workbench): keep the folder mark in place while a run state change reads it again`, or `Server: check that shownModel matches the profile list for connection models`. Put an issue number at the end, as in `(#310)`.

## Open a pull request

Open the pull request against `develop`, not `main`. The template asks why the change is needed, what changed (including the spec), how you verified it, and what you could not verify.

Keep one topic per pull request. Refactoring that a fix needs can come along with it; unrelated cleanups go in their own pull request. Add before and after screenshots for a visible UI change.

## Review and merge

A maintainer reviews each pull request. Pull requests are merged into `develop` with a merge commit, and `main` moves only when a release is cut.

## License

Corral is released under the [MIT License](LICENSE). By contributing, you agree that your contribution is licensed under it as well.

# Contributing to Corral

Use English or Korean for issues and pull requests. Corral is in alpha. Report the version and how you launched it so maintainers can reproduce the behavior.

## Report a problem or propose a change

Search the [open issues](https://github.com/fromiron/corral/issues) first. If you need a new issue, use the bug or feature form.
Give steps from a screen others can reach, what happened, and what you expected. Describe the problem a new feature would solve.
Leave keys, tokens, private paths and conversation text out of public reports.

Report vulnerabilities [privately on GitHub](https://github.com/fromiron/corral/security/advisories/new).
Include the version, launch method and reproduction steps.

Discuss behavior changes in an issue before submitting a pull request. Typos, broken links and small fixes can go straight to review.

## Set up and verify

1. Follow [Build from source](README.md#build-from-source). Use simulated agents for ordinary development.
2. Inspect the implementation and relevant tests. Follow the [living documentation rules](AGENTS.md#living-ssot-rules).
   Update the [existing owner](AGENTS.md#active-ssot-index) when a contract changes or you find a discrepancy.
3. For new behavior or a permission, data or cancellation boundary, reproduce the counterexample before implementing the change.
   For UI text, keep the [English](packages/react/src/messages/en.json) and [Korean](packages/react/src/messages/ko.json) keys aligned.
4. Run the applicable [checks](README.md#checks) and [targeted tests](docs/guides/testing.md). Normal CI uses no paid models or search.
   If you use a coding agent, review its diff and verification yourself. [AGENTS.md](AGENTS.md) also covers design, dependencies and live tests.

## Branches and review

Branch from `develop`. Use a prefix such as `fix/`, `docs/` or `ci/`. Write a short commit subject about the outcome and include the issue number when applicable.
Open the pull request against `develop`. Keep it to one topic. Follow the [review template](.github/pull_request_template.md).
Include the checks you ran, results, verification gaps and before-and-after screenshots for visible UI changes.
A maintainer reviews changes before a merge commit into `develop`. The release process advances `main`.

## Commit attribution

[Claude settings](.claude/settings.json) disable default commit and PR attribution.
The optional [Git hook](.githooks/prepare-commit-msg) strips lines that match known AI co-author
names and addresses. It preserves human credits, body text and line endings.

From the repository root, check the current hook path and run the Python 3 self-test.

```sh
git config --show-origin --get core.hooksPath
.githooks/prepare-commit-msg --self-test
```

If no path is configured, Git uses its default hooks directory. Check that directory
for hooks you still need. Setting a new path replaces the entire set of hooks for
this clone. Integrate the script with existing hooks if necessary. To use this
directory for the clone, run `git config --local core.hooksPath .githooks`.

`git commit --no-verify` still runs `prepare-commit-msg`. Check PR bodies,
API-created commits and commits made with a different hook path separately.

## License

By contributing you agree to license your contribution under the [MIT License](LICENSE).

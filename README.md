<p align="center">
  <img src="apps/desktop/build/icon.png" width="88" alt="Corral">
</p>

<h1 align="center">Corral</h1>

<p align="center"><strong>Run free. See everything.</strong></p>

<p align="center">A glass-box development environment for AI coding agents.</p>

<p align="center"><strong>Observe · Compare · Verify</strong></p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="docs/guides/quickstart.md">Quickstart</a> ·
  <a href="#build-from-source">Build from source</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="README.ko.md">한국어</a>
</p>

When an agent says a bug is fixed, you can open the diff next to its answer, check which version passed the tests and see what changed since. Corral keeps the conversation, Git worktree and review together. You can try a second approach in a separate worktree before choosing what to keep.

![A simulated checkout fix in Studio. The changes open beside the answer: two files, the diff of checkout.mjs, and a passing Checkout check under Evidence.](docs/assets/readme/workbench-review.en.png)

> [!WARNING]
> **Alpha.** This guide covers the source in this branch. Features and storage formats can change. Check [Releases](https://github.com/fromiron/corral/releases) for the packages and installation notes for your version.

## Try Corral

- **Without a model.** [Download the desktop app](#download) and choose **See the demo without a model** on the first screen. Choose **Run example** to follow a sign-in fix in a conversation, or **View a finished example** to open the Brief directly. Compare the two sign-out flows, open the changed line and edit the example to see which version the simulated check covered. Leave the demo to pick up your draft.
- **With a model.** Go to **Settings → Models → Connections → Add provider**. Use a supported subscription, an API key, an OpenAI-compatible endpoint or an external agent. [Model connections](docs/guides/models.md) covers setup, including local endpoints and DeepSeek on Hive.

### Send a request

Open **New conversation** and choose a model. You can ask a question without linking a folder.
For a code change, choose **Link folder** beside your first draft in an empty project or link the folder in **Settings**. Choose **Where the next request runs** before sending.

- **Worktree** starts from a commit by default. Select **Source HEAD + uncommitted changes** to include eligible local edits.
- **Source folder** gives managed file tools read access. Shell commands can still change the originals.

Review the repository's shared configuration and **Permissions** before sending. If the settings fail to save,
your draft stays put. The [Quickstart](docs/guides/quickstart.md) walks through a fix from linking a folder to reviewing and applying changes.

### Follow and resume work

- **Needs you** collects requests awaiting input or approval. The [assistant](docs/specs/product-contract.md#6-비서와-회의) can show **Status** without a model call.
- Choose **Send to → Add to this work** in the composer to steer a run, or press **Alt+Enter** to queue a separate request. If the run succeeds before reading your message, Corral [carries it forward](docs/specs/features/composer-flow.md#대기-요청과-넘겨받기). Failed and cancelled runs skip that handoff.
- **Compare models** sends the same request to multiple models in separate conversations. In a Git project each starts in its own worktree. Open **Review changes** to check the tested version and rerun checks after edits.
- New workspaces [resume eligible interrupted work](docs/specs/execution-and-safety.md#중단된-작업-이어가기) automatically after restart. If a run stays interrupted, check the recovery options under the answer. **Run original request again** starts over.

### Work from GitHub

With GitHub CLI (`gh`) signed in, open **Issues** or **Pull requests** to search across linked github.com repositories and save filters. **Start conversation** attaches the selected item to a draft. You choose when to send it.

Open a linked PR from **Session details**. **Brief** shows evidence for the comparison, **Summary** shows the description and reviewers, **Timeline** follows the discussion, and **Code** opens file diffs. When CI fails, read the log and choose **Rerun failed checks**. Corral checks both the base and head trees before attributing local evidence to a PR. You can still review a complete text file when the same PR includes a binary file.

## Plans, advice and meetings

In a **New meeting**, pick a team or individual participants. Choose **Answer apart** to collect independent replies. Review the decisions and remaining disagreements before choosing **Hand off to work**. You can start work when the destination is ready. If that conversation already has an active request or a draft being edited, the handoff stays a draft.

Save the participants you call often as [bots and teams](docs/specs/features/meeting-decisions.md#봇과-팀의-저장-범위) in **Library → Bots**. Built-in ones are ready to use, and a team can be exported to a file and imported elsewhere. You can also open a meeting from a passage of an answer, one of your requests or your review comments.

Ask for the outcome in your own words. The agent decides which steps and tools to use. To discuss the approach first, start the message with `/plan`. To have the agent work through implementation and verification for this request, use `/persistent`.

With **Advisor** on, the agent can ask another model for a second opinion when needed. **Review once** lets you choose a model to check an existing answer. Its feedback appears below the original. Both can incur charges.

Choose **Use this answer** to show a suggested answer on this device. **Show original** restores the original text. **Apply advice in a new request** prepares a draft that you can edit before sending. Review file changes separately in **Changes**.

## Reuse and automate

- **Library** holds what you give your agents: skills, bots, MCP servers, hooks and extensions, and the Harnesses that combine them.
- **Schedules** in a project's settings repeat a request. A schedule can run every time, or only when files or open pull requests have changed. See [Scheduled runs](docs/specs/execution-and-safety.md#예약-실행).
- **Other coding agents** can hand work to Corral through `corral mcp`, follow it and run your registered checks. Approvals and questions still come to you. Copy the command from **Settings → About → Connect other agents**. See [Work from outside](docs/specs/api-contract.md#cli와-외부-에이전트).

## What Corral can see

The desktop app stores conversation and run history in local SQLite. Unsent drafts stay in browser storage on this device. The model receives your request and its context, which may include file contents and tool output. Live calls can incur charges. A live native conversation with automatic naming can make one extra request to the same model after a successful answer. External agents, meetings and side questions are excluded.

| | Native execution | External agents |
| --- | --- | --- |
| Runtime | Corral runs the model through [Pi](https://github.com/earendil-works/pi) and manages tools, skills and extensions. | Agents such as Cursor, Codex ACP and Claude Code ACP can handle a conversation through the [Agent Client Protocol (ACP)](docs/specs/llm-runtime.md#acp-외부-에이전트). |
| Records | Compare the context sent in successive recorded requests. Inspect tool calls, permission decisions, reported tokens, cached input and cost estimates. | Distinguish agent-reported activity from file changes Corral observes through snapshots. Internal model requests and full context are unavailable. |
| Permissions | Corral applies the selected policies to managed tools. | The agent uses its own policies. Corral handles supported permission requests the agent sends. |

A Git worktree separates working copies without providing an OS sandbox. External agents run under your account and may access files outside the worktree without asking Corral.

Open **Trace → Request history** to inspect an earlier request. Choose **More → Events**, select a row and choose **View the run at this step**. Your draft and the work in progress stay as they are.

## Terms

- **Run** is one execution of a request. A conversation can contain many runs.
- Choose **View Brief** under an answer or type `/brief` to compare screens, components, flows or code. You can inspect changed lines without configuring a scenario. Choose **Capture screens** to review a suggested preview command and page before running both versions. Expand checks and review records for the supporting details.
- **Trace** shows the observed actions and evidence behind a conversation’s requests.
- **Harness** defines the tools, skills and extensions available to an execution.

## Download

The desktop app includes a local runtime. Install Git separately for worktrees and GitHub CLI (`gh`) for pull requests. Choose a package from [Releases](https://github.com/fromiron/corral/releases). Check the release notes for availability and verify the file against the published `SHA256SUMS.txt`.

To [push rewritten history after a rebase in Corral](docs/specs/workbench.md#리베이스-뒤-원격-이력-변경), use Git 2.46 or later so Corral can pin the push to the destination you reviewed.

| System | Package | Notes |
| --- | --- | --- |
| Windows x64 | `Corral-<version>-x64-setup.exe` | Installs for the current user |
| Windows x64 | `Corral-<version>-x64-portable.exe` | Extracts on each launch |
| Linux x64 | `Corral-<version>-x86_64.AppImage` | Single executable |
| macOS Apple Silicon | `Corral-<version>-arm64.dmg` or `Corral-<version>-arm64.zip` | Check signing and notarization in the release notes |

To use the bundled [CLI](packages/cli/README.md), choose **Settings → About → Add to PATH**. Open a new terminal and run `corral --help`.

Windows and Linux builds are unsigned. Gatekeeper may block macOS packages without Developer ID signing and notarization. Verify the package and publisher before proceeding past any OS warning.

On Linux, make the AppImage executable and run it.

```sh
chmod +x Corral-*-x86_64.AppImage
./Corral-*-x86_64.AppImage
```

AppImages need FUSE 2 (`libfuse2`, or `libfuse2t64` on Ubuntu 24.04). Without it, run `./Corral-*-x86_64.AppImage --appimage-extract-and-run`. See the [Desktop guide](apps/desktop/README.md) and [Release guide](docs/guides/release.md).

## Known limits

- Standard packages use manual updates. Check Releases for signing details and for validation on Apple Silicon hardware outside CI.
- Providers and agents determine authentication, model availability and quota reporting. ACP v2 is a preview.
- Private reasoning and individual file reads inside shell commands can be out of view. Missing usage is unknown, and cost estimates may differ from your bill.
- Corral opens PRs from branches in the same github.com repository. Forks can be inspected on GitHub. Generated interactive canvases run only in an isolated desktop window.

## Build from source

Use [Node 26.14.0](.node-version) or a later 26.x and [pnpm 12.31.0](package.json). On Linux, building `node-pty` requires Python 3, `make` and a C++ compiler. [Desktop packaging](apps/desktop/README.md) also requires Rust and Cargo.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` runs Studio with simulated agents. Open the address printed in the terminal. To go straight to the demo, append `/demo` to that address and choose **View a finished example**.

To use a connected model, stop the demo and choose one of the following commands.

| Command | Purpose |
| --- | --- |
| `pnpm dev --live` | Develop Studio with a local server and hot reload. |
| `pnpm serve` | Rebuild Studio and serve it from the local server. |
| `pnpm corral dev` | Serve the existing Studio build. The CLI builds it only if `apps/studio/dist/index.html` is missing. |

On Linux and macOS, run `pnpm --filter @corral/code-intelligence build:helper` with Rust 1.96 or later and Cargo to speed up file content searches in the local server. The desktop package includes the helper. Windows and checkouts without the helper use the built-in search.

Run `pnpm storybook` to work on UI components. See `pnpm corral --help` for running requests and inspecting results.

### Checks

Install [the test prerequisites](docs/guides/testing.md#준비) first. Storybook and the smoke tests use Chromium. Linux isolation tests also use Bubblewrap.

The tests for pushing rewritten history after a rebase require Git 2.46 or later. The merge and rebase signing tests use OpenSSH’s `ssh-keygen`.

```sh
pnpm contracts:check
pnpm lint
pnpm typecheck
pnpm test --maxWorkers=2
pnpm test:dev
pnpm build
pnpm test:e2e
```

Run `pnpm deps:check` when dependencies change. The full `pnpm release:gate` includes extended browser checks, performance tests and a dependency inventory. Ordinary CI and the release gate make no paid model or search calls. See [Testing](docs/guides/testing.md) and [Release](docs/guides/release.md) for prerequisites and separate live checks.

## Documentation

- [Quickstart](docs/guides/quickstart.md) · [Model connections](docs/guides/models.md) · [Desktop](apps/desktop/README.md) · [CLI](packages/cli/README.md)
- [Contributing](CONTRIBUTING.md) · [Testing](docs/guides/testing.md) · [Release](docs/guides/release.md)
- The [active document index](AGENTS.md#active-ssot-index) lists the owner of each contract. If a description differs from the current implementation, update the document to reflect the code.

## License

[MIT](LICENSE). See [dependency records](docs/dependency-lock.json) and [third-party notices](THIRD-PARTY-NOTICES) for bundled components.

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

- **Without a model.** [Download the desktop app](#download) and choose **See the demo without a model** on the first screen, then **Run example**. In a conversation without a model, **Try the simulation demo** opens the same demo. Leave it to pick up your draft.
- **With a model.** Go to **Settings → Models → Connections → Add provider**. Use a supported subscription, an API key, an OpenAI-compatible endpoint or an external agent. [Model connections](docs/guides/models.md) covers setup, including local endpoints and DeepSeek on Hive.

### Send a request

Open **New conversation** and pick a model. A question can start without a folder. For a code change, follow the [Quickstart](docs/guides/quickstart.md) or try this in a project with a checkout form.

> A failed payment shows the same error twice. Remove duplicates, keep distinct errors in order, and add a regression test.

1. Open **Settings**, select your project under **Project** and link its folder. Review any shared skills, checks and setup commands before trusting them.
2. In **Where the next request runs**, choose **Worktree** for a separate Git working copy. It starts from a commit by default. Select **Source HEAD + uncommitted changes** to include eligible local edits. With **Source folder**, managed file tools can only read, but commands can change the original files.
3. Check **Permissions** and send. If you just changed permissions, Corral waits for confirmation before preparing the worktree or starting a new run. If saving fails, the draft stays put. Retry the setting, then send again.

The conversation list marks unsent drafts on this device, and you can pin conversations across projects. **Needs you** collects the runs waiting for you: read why each one stopped and answer there. While you work in Studio, [in-app notifications](docs/specs/features/in-app-notifications.md) can take you to another conversation when a run succeeds, fails or needs your input.

### Ask the assistant

The [assistant](docs/specs/features/assistant.md) sits at the top of the sidebar and knows every project. **Status** lists what waits for you, what is running and what finished, with failed checks and unapplied changes first. It is drawn from Corral's records and needs no model.

Ask it what to do next, and it can propose a bot, a meeting or a piece of work as a card. Nothing is created until you press the card's button. The assistant does not edit files or run commands.

## Follow the work

Keep an editor, a terminal or a browser beside the conversation. While work is in progress, send a message to change direction. To save it for later, press **Alt+Enter**. The activity line shows current work and lets you stop it.

### Compare approaches

Before sending, choose **Compare models** and select two or more models. Each gets the same request in its own conversation. In a Git project, each starts in a separate worktree from the same starting point. Compare the answers, settings, diffs, checks and reported usage side by side.

### Check the result

Choose **Review changes** under an answer. The changes open beside the conversation and read from top to bottom: the files, then the **Evidence** for them.

- Open a file where it stands, comment on its lines and mark it **Reviewed**. **Request changes** sends your comments back to the agent.
- **Checks** shows the output of your project's registered checks. When one fails after a run, Corral runs it on the starting version too and says whether it is **newly failing** or **failed before the change too**. Rerun checks after the files change.
- For a configured visual scenario, compare browser captures of both versions.
- **Apply** copies the changes to your source folder. The menu beside it records an approval without applying, and the approval covers only the version you reviewed. A conversation with unapplied changes is not marked done.
- To share a branch instead, open **Git** from the **⋯** menu, commit and push. When opening a pull request, choose the **Base** branch and review the proposed description and evidence.

If a run is interrupted, choose **Continue from where it stopped** at the end of that answer. When there is no point to continue from, **Run original request again** starts it over.

### Work from GitHub

With GitHub CLI (`gh`) signed in, open **Issues** or **Pull requests** to search across linked github.com repositories and save filters. **Start conversation** attaches the selected item to a draft. You choose when to send it.

Open a linked PR from **Session details**. **Brief** shows evidence for the comparison, **Summary** shows the description and reviewers, **Timeline** follows the discussion, and **Code** opens file diffs. When CI fails, read the log and choose **Rerun failed checks**. Corral checks both the base and head trees before attributing local evidence to a PR. You can still review a complete text file when the same PR includes a binary file.

## Plans, advice and meetings

In a **New meeting**, pick a team or choose the participants yourself. **Answer apart** collects independent answers. Settle the open questions and disagreements in the **Decisions** beside the conversation, then choose **Hand off to work** to start it or leave a draft. The meeting shows how the work turned out, so you can take it back to the same participants.

Save the participants you call often as [bots and teams](docs/specs/features/meeting-bots.md) in **Library → Bots**. Built-in ones are ready to use, and a team can be exported to a file and imported elsewhere. You can also open a meeting from a passage of an answer, one of your requests or your review comments.

Ask for the outcome in your own words. The agent decides which steps and tools to use. To discuss the approach first, start the message with `/plan`. To have the agent work through implementation and verification for this request, use `/persistent`.

With **Advisor** on, the agent can ask another model for a second opinion when needed. **Review once** lets you choose a model to check an existing answer. Its feedback appears below the original. Both can incur charges.

Choose **Use this answer** to show a suggested answer on this device. **Show original** restores the original text. **Apply advice in a new request** prepares a draft that you can edit before sending. Review file changes separately in **Changes**.

## Reuse and automate

- **Library** holds what you give your agents: skills, bots, MCP servers, hooks and extensions, and the Harnesses that combine them.
- **Schedules** in a project's settings repeat a request. A schedule can run every time, or only when files or open pull requests have changed. See [Scheduled runs](docs/specs/features/scheduled-runs.md).
- **Other coding agents** can hand work to Corral through `corral mcp`, follow it and run your registered checks. Approvals and questions still come to you. Copy the command from **Settings → About → Connect other agents**. See [Work from outside](docs/specs/features/external-work.md).

## What Corral can see

The desktop app runs a local server and stores conversation and run history in SQLite. Unsent drafts stay in browser storage on the device. A connected model receives the request and the context supplied to it, which can include files and tool output. Live calls can incur charges. After the first answer in an untitled conversation, Corral makes one short extra request to the same model to name it.

| | Native execution | External agents |
| --- | --- | --- |
| Runtime | Corral runs the model through [Pi](https://github.com/earendil-works/pi) and manages tools, skills and extensions. | Agents such as Cursor, Codex ACP and Claude Code ACP can handle a conversation through the [Agent Client Protocol (ACP)](docs/specs/features/acp-adapter.md). |
| Records | Compare the context sent in successive recorded requests. Inspect tool calls, permission decisions, reported tokens, cached input and cost estimates. | Distinguish agent-reported activity from file changes Corral observes through snapshots. Internal model requests and full context are unavailable. |
| Permissions | Corral applies the selected policies to managed tools. | The agent uses its own policies. Corral handles supported permission requests the agent sends. |

A Git worktree separates working copies without providing an OS sandbox. External agents run under your account and may access files outside the worktree without asking Corral.

Open **Trace → Request history** to inspect an earlier request. In **Events**, select a row and choose **View the run at this step**. Your draft and the work in progress stay as they are.

## Terms

- **Run** is one execution of a request. A conversation can contain many runs.
- **Brief** brings together completion criteria, checks, visual comparisons and their sources.
- **Trace** shows the observed actions and evidence behind a conversation’s requests.
- **Harness** defines the tools, skills and extensions available to an execution.

See the [Glossary](docs/specs/glossary.md).

## Download

The desktop app includes a local runtime. Install Git separately for worktrees and GitHub CLI (`gh`) for pull requests. Choose a package from [Releases](https://github.com/fromiron/corral/releases). Check the release notes for availability and verify the file against the published `SHA256SUMS.txt`.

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

Use [Node 26.14.0](.node-version) or a later 26.x and [pnpm 12.26.0](package.json). On Linux, building `node-pty` requires Python 3, `make` and a C++ compiler. [Desktop packaging](apps/desktop/README.md) also requires Rust and Cargo.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the link printed in the terminal. `pnpm dev` runs Studio with simulated agents. To use a connected model, stop the demo and choose one of the following commands.

| Command | Purpose |
| --- | --- |
| `pnpm dev --live` | Develop Studio with a local server and hot reload. |
| `pnpm serve` | Rebuild Studio and serve it from the local server. |
| `pnpm corral dev` | Serve the existing Studio build. The CLI builds it only if `apps/studio/dist/index.html` is missing. |

On Linux and macOS, run `pnpm --filter @corral/code-intelligence build:helper` with Rust and Cargo to speed up file content searches in the local server. The desktop package includes the helper. Windows and checkouts without the helper use the built-in search.

Run `pnpm storybook` to work on UI components. See `pnpm corral --help` for running requests and inspecting results.

### Checks

Install [the test prerequisites](docs/guides/testing.md#준비) first. Storybook and the smoke tests use Chromium. Linux isolation tests also use Bubblewrap.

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

The [specifications](docs/specs/README.md) define current behavior. Most are in Korean.

| Topic | Documentation |
| --- | --- |
| Getting started | [Quickstart](docs/guides/quickstart.md) · [Model connections](docs/guides/models.md) · [Desktop](apps/desktop/README.md) |
| Product | [Vision](VISION.md) · [Scope](docs/specs/product.md) · [Constitution](docs/specs/constitution.md) |
| Workbench | [Workbench](docs/specs/workbench.md) · [Session panel](docs/specs/features/session-panel.md) · [Steering](docs/specs/features/steering.md) |
| Collaboration | [Assistant](docs/specs/features/assistant.md) · [Meetings](docs/specs/features/meeting-decisions.md) · [Comparing attempts](docs/specs/features/compare.md) · [Advisor](docs/specs/features/advisor.md) |
| Review | [Brief](docs/specs/features/proof-brief.md) · [GitHub work](docs/specs/features/github-work.md) · [Pull requests](docs/specs/features/pull-requests.md) |
| Reuse | [Library](docs/specs/features/library.md) · [Bots and teams](docs/specs/features/meeting-bots.md) · [Scheduled runs](docs/specs/features/scheduled-runs.md) · [Work from outside](docs/specs/features/external-work.md) |
| Execution | [Architecture](docs/specs/architecture.md) · [Execution and safety](docs/specs/execution-and-safety.md) · [Harness](docs/specs/harness-contract.md) · [ACP](docs/specs/features/acp-adapter.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) · [AGENTS.md](AGENTS.md) · [Testing](docs/guides/testing.md) · [Release](docs/guides/release.md) |

## Repository layout

| Path | Role |
| --- | --- |
| `apps/studio`, `packages/react` | Workbench, conversations, meetings, comparison and review |
| `apps/desktop` | Electron shell and packaged local runtime |
| `apps/server`, `packages/client` | Local service, REST/SSE and client |
| `packages/core`, `packages/contracts` | Coordinator, request and execution contracts, run controls |
| `packages/storage-sqlite`, `packages/adapter-pi`, `packages/adapter-acp`, `packages/pi-runtime-port`, `packages/local-intelligence`, `packages/code-intelligence` | Storage, execution adapters, shared runtime logic, optional local embeddings and code analysis |
| `packages/cli`, `packages/testkit`, `tools/release`, `tests/live` | CLI, testing and release tooling |

## License

[MIT](LICENSE). See [dependency records](docs/dependency-lock.json) and [third-party notices](THIRD-PARTY-NOTICES) for bundled components.

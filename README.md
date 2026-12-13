<p align="center">
  <img src="apps/desktop/build/icon.png" width="88" alt="Corral">
</p>

<h1 align="center">Corral</h1>

<p align="center"><strong>Run free. See everything.</strong></p>

<p align="center">A local-first glass-box development environment for AI coding agents.</p>

<p align="center"><strong>Observe · Compare · Verify</strong></p>

<p align="center">
  <a href="#download">Download</a> ·
  <a href="docs/guides/quickstart.md">Quickstart</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="README.ko.md">한국어</a>
</p>

Start with one model and a request. Corral brings the conversation, Git worktree, run comparison and review into one agentic development environment (ADE). Let the agent work within the boundaries you choose, then inspect the actual changes and checks before deciding what to keep.

![A simulated checkout fix in Studio. The Brief shows two changed files, a check that passed on Head and no run on Base.](docs/assets/readme/workbench-brief.en.png)

> [!WARNING]
> **Alpha.** This README describes the development branch. Features and stored data formats may change between versions. Check [Releases](https://github.com/fromiron/corral/releases) for the capabilities and installation notes of your build.

## Why Corral?

| | What you can see |
| --- | --- |
| **Observe** | Inspect recorded model requests, context, tools, progress, usage and permission decisions. See which values were measured, estimated or unavailable. |
| **Compare** | Send the same request to different models or teams, or fork from a retained state. Compare answers, settings, diffs, checks and usage alongside the original run. |
| **Verify** | Find the Git tree a check actually covered, compare browser captures for configured scenarios and trace completion criteria to the decisions that defined them. |

## Start with a request

1. Connect a model and open **New conversation**. You can start without a meeting, [Crew](#terms) or custom flow.
2. For code changes, link a Git project, choose a worktree and review the permissions.
3. Send a request such as “Show each payment error once, keep distinct errors in order and add a regression test.” Follow progress in the conversation.
4. Open **Changes** to inspect the diff, checks and **Brief**. Compare another run if you need a second approach.
5. Decide whether to apply the changes to the source folder or share them in a pull request.

A worktree keeps Git working copies separate. It provides no operating-system sandbox. The [Quickstart](docs/guides/quickstart.md) walks through the process.

## Built for capable models

Choose a supported subscription, API key or compatible endpoint. Corral's managed runtime avoids duplicate skill declarations and can replace identical file reads with references to retained sources. The context view shows changes between comparable requests. Usage separates reported tokens, cached input and cost estimates. See [Vision](VISION.md) for the longer-term design principles.

## Two ways to run agents

| | Native execution | External agents |
| --- | --- | --- |
| Runtime | [Pi](https://github.com/earendil-works/pi), managed by Corral | Agent Client Protocol (ACP), optional for a whole conversation or one team role |
| Models and tools | Supported providers, skills, extensions and managed tools | The agent's own connections, tools and settings |
| Observation | Recorded requests, context and tool events | Agent-reported activity and file changes observed by the host from snapshots |
| Permissions | Corral's tool and request policies | The agent's policies, with Corral handling supported permission requests |

ACP agents such as Codex ACP, Claude Code ACP and Antigravity run on the host. Corral adds no sandbox. Depending on their own policies, agents may write files and access paths outside the worktree. Corral cannot see their internal model requests or full context. See [Model connections](docs/guides/models.md) and the [ACP specification](docs/specs/features/acp-adapter.md).

## A workbench for real development

- **Projects and GitHub.** Switch between pinned conversations, return to a draft, or pick up work from an issue or pull request across projects.
- **Developer tools.** Keep the editor, terminal, browser and diffs beside the conversation. Choose MCP tools for your roles and review shared project settings before trusting their skills and checks.
- **Run controls and history.** Steer, pause, resume or stop supported runs. Fork from a retained state or inspect recorded events offline with Replay. Replay does not rerun the agent.

### Meetings and teams

When you need independent opinions, ask several models in a blind round, compare their answers on the whiteboard and adopt a decision. Hand selected criteria to a Crew or edit its flow by dragging and connecting steps. An Advisor can watch work and offer suggestions. Set up **Required review** separately to require a pass before submission.

![Optional Team composition showing design, implementation and verification steps](docs/assets/readme/team-composition.en.png)

## What did the checks cover?

In the example above, the checkout check passed on Head. Nobody ran it on Base, so the record alone cannot establish that it failed before the change. If the files change again, the earlier pass belongs to the earlier tree.

The **Brief** in **Changes** separates host observations, agent summaries, stale records and missing evidence. It links review findings to completion criteria and, when applicable, the original meeting cards. Pull request evidence depends on the trees Corral can confirm. Private model reasoning and individual reads inside shell commands can remain outside its view.

## Terms

- **Crew** is a reusable team with saved roles and a flow. A group of nodes in the flow is a separate concept.
- **Brief** collects criteria, checks, visual comparisons and their sources in Changes. You decide whether the result meets the requirements.
- **Run controls** let you steer a run or pause, resume, cancel or restart supported work.
- **Advisor** watches another role’s work and offers suggestions.
- **Worktree** is a separate Git working copy.
- **Harness** brings together a role's tools, skills and extensions.

See the [Glossary](docs/specs/glossary.md).

## Download

Choose a package from [Releases](https://github.com/fromiron/corral/releases). Check the release notes for availability and verify the file against the published `SHA256SUMS.txt`.

| System | Package | Notes |
| --- | --- | --- |
| Windows x64 | `Corral-<version>-x64-setup.exe` | Installs for the current user |
| Windows x64 | `Corral-<version>-x64-portable.exe` | Extracts on each launch |
| Linux x64 | `Corral-<version>-x86_64.AppImage` | Single executable |
| macOS Apple Silicon | `Corral-<version>-arm64.dmg` or `Corral-<version>-arm64.zip` | Check signing and notarization in the release notes |

Windows and Linux builds are unsigned. Gatekeeper may block macOS packages without Developer ID signing and notarization. Verify the package and publisher before proceeding past any OS warning.

On Linux, make the AppImage executable and run it.

```sh
chmod +x Corral-*-x86_64.AppImage
./Corral-*-x86_64.AppImage
```

AppImages need FUSE 2 (`libfuse2`, or `libfuse2t64` on Ubuntu 24.04). Without it, run `./Corral-*-x86_64.AppImage --appimage-extract-and-run`. See the [Desktop guide](apps/desktop/README.md) and [Release guide](docs/guides/release.md).

## First steps

The desktop package includes the local runtime. Open **Settings → Models → Connections → Add provider**. Install Git separately for worktrees and sign in with GitHub CLI (`gh`) for pull requests. Without a model, choose **Explore a recorded sample** in an empty project to inspect a scripted run.

## Known limits

- Alpha data formats can change. Releases have no update feed by default. Check Releases for updates and for any validation of macOS arm64 on Apple Silicon outside CI.
- Providers and agent versions determine authentication, model and quota support. ACP v2 is a preview. An external agent can act without sending Corral a permission request.
- Context and evidence can be incomplete. Missing usage is unknown. A subscription cost estimate is not a bill.
- Opening pull requests requires `gh` and a github.com repository. Generated interactive previews run only in the isolated desktop window.
- Most specifications and the testing, release and evaluation guides are written in Korean.

## Build from source

Use [Node 26.14.0](.node-version) or a later 26.x and [pnpm 12.26.0](package.json). On Linux, building `node-pty` requires Python 3, `make` and a C++ compiler. Desktop packaging also requires a Rust toolchain (`cargo`).

```sh
pnpm install --frozen-lockfile
pnpm dev          # Browser Studio with simulated agents
pnpm dev --live   # Studio with a local server and connected models
pnpm serve        # Production Studio and local server
pnpm storybook    # Component development
pnpm corral export <run-id> --workspace <dir> --out run.json
```

`pnpm dev` and `/demo` use simulated agents. Live requests may incur charges.

### Checks

```sh
pnpm contracts:check
pnpm deps:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm release:gate
```

See [Testing](docs/guides/testing.md) and [Release](docs/guides/release.md) for when to run each check. Ordinary CI makes no paid model or search calls.

## Documentation

Corral is developed spec-first. The [specifications](docs/specs/README.md) are the source of truth for current behavior.

| Topic | Documentation |
| --- | --- |
| Direction and scope | [Vision](VISION.md) · [Product](docs/specs/product.md) · [Constitution](docs/specs/constitution.md) |
| Workbench | [Workbench](docs/specs/workbench.md) · [Run comparison](docs/specs/features/compare.md) · [Meetings](docs/specs/features/meeting-whiteboard-plan.md) |
| Evidence | [Proof Brief](docs/specs/features/proof-brief.md) · [Pull requests](docs/specs/features/pull-requests.md) |
| Execution | [Architecture](docs/specs/architecture.md) · [Execution and safety](docs/specs/execution-and-safety.md) · [Run controls](docs/specs/features/reins.md) |
| Models and extensions | [Model connections](docs/guides/models.md) · [Harness](docs/specs/harness-contract.md) · [ACP](docs/specs/features/acp-adapter.md) |
| Contributing | [CONTRIBUTING.md](CONTRIBUTING.md) · [AGENTS.md](AGENTS.md) · [Testing](docs/guides/testing.md) |

## Repository layout

| Path | Role |
| --- | --- |
| `apps/studio`, `packages/react` | Workbench, conversations, meetings, teams, comparison and review |
| `apps/desktop` | Electron shell and packaged local runtime |
| `apps/server`, `packages/client` | Local service, REST/SSE and client |
| `packages/core`, `packages/contracts`, `packages/runner-langgraph` | Coordinator, graph compilation, contracts and flow execution |
| `packages/storage-sqlite`, `packages/adapter-pi`, `packages/adapter-acp`, `packages/pi-runtime-port`, `packages/local-intelligence` | Storage, execution adapters, shared runtime logic and optional local embeddings |
| `packages/cli`, `packages/testkit`, `tools/release`, `tests/live` | CLI, testing and release tooling |

## License

[MIT](LICENSE). See [dependency records](docs/dependency-lock.json) and [third-party notices](THIRD-PARTY-NOTICES) for bundled components.

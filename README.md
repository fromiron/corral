<p align="center">
  <img src="apps/desktop/build/icon.png" width="88" alt="">
</p>

<h1 align="center">Corral</h1>

<p align="center">
  A local-first AI workbench. Let several models argue a change out, adopt a decision, run it in its own Git worktree, and review it in a Brief that marks what Corral observed and what a model only claimed.
</p>

<p align="center">
  English · <a href="README.ko.md">한국어</a>
</p>

> [!WARNING]
> **Alpha.** The latest release, `0.0.1-alpha.1`, predates most of the workflow below: blind meeting rounds and the board, the Crew plan, `Accept edits & checks`, round forks, the Brief, harness proposals, shared config, external agents, interactive previews and replay. [Build from source](#build-from-source) to try them. Releases ship without an update feed and without a publisher signature (a macOS build is signed only when the release owner supplies Apple credentials). A later alpha may store data in a way an earlier one cannot read.

## How Corral works

One change moves through five steps. Each step keeps a link to the one before it, so the Brief at the end can point back to the meeting card a criterion came from.

### 1. Decide in a meeting

- **Answer blind.** With **Blind round** on, one message goes to every participant at once, each on its own model. No participant reads the others' answers in that round.
- **Read the code first.** In a linked and trusted folder, participants may list and read files before they answer. They cannot change anything, and an answer names only the files it actually read.
- **A typed board.** When the round is done, **Ask secretary for a plan** has the secretary write the minutes, and the whiteboard sorts them into cards: issues, positions, agreements, dissent, unverified facts and decision candidates. A cancelled or failed answer never counts as agreement.
- **Work the cards.** **Pin passage** quotes an answer, **Group as alternatives** sets cards side by side, **Ask for a challenge** has chosen participants argue against one card, and **Adopt as…** or **Reject** moves a card into the decision draft. A rejected card stays on record as a rejected alternative.
- **Versioned decisions.** **Adopt decision** saves the draft as the next decision version (Decision v1, v2…). Each adopted line keeps a link to its source card, and the decision keeps the dissent that remains.

### 2. Shape the Crew plan

- **Hand off to work** carries the adopted decision into a conversation. The **Crew plan** sets the pattern, the steps to include, a model for each step, review rounds, **Ask me before finishing**, breakpoints, an [Outrider](#terms) and a proof scenario.
- A local compiler checks every change at once, with no model call. A choice that does not fit says which field to fix and keeps the last valid plan. A plan takes 1 to 6 completion criteria and never cuts the decision's list silently: you choose which lines go in. A plan grants no permissions.
- A conversation with completion criteria opens the same Crew plan in its panel. When a fixed pattern is not enough, **Edit flow** opens the [D&D](#terms) flow graph of a saved [Crew](#terms), where you place and connect steps, loops and review decisions by hand.

![A Crew open in Team composition: the request and its completion criteria, a design step, an implementation and verification loop, and the final result](docs/assets/readme/team-composition.en.png)

### 3. Run it in a worktree and steer it

- **A worktree per conversation.** On a linked and trusted Git folder, sending a request first makes the conversation's [worktree](#terms) and runs the project's setup command, so the run changes files without touching your source folder. Choose **Read only** to let a run read the folder where it is.
- **`Accept edits & checks`.** Beside Ask, Accept edits and Auto, this permission mode lets a run edit files, run the project's trusted registered checks and use this conversation's worktree preview without asking. Any other command still asks first.
- **Build and break across providers.** Each role can run on a model from a different provider. The **Build and break** template builds the change, has another role try it in a browser preview the way a user would, and lets a third judge from what the preview showed, for up to three rounds.
- **Steer with [Reins](#terms).** The run record shows each step, tool call and model request as it happens. Pause, resume or **Stop the run**, cancel or restart one step, and send a message that **Join**s the current step, **Interrupt**s it, or waits as the **Next request**. A breakpoint stops a run before a step so you can read its input and change its settings.
- **Fork from the past.** On a finished Crew run, **Run again from here** on a step, or **Fork from Round *n* (files from then)** on a loop round, opens a sub-session with the files of that moment. The original stays as it was, and the two runs can be compared side by side.
- **External agents.** **Settings → Models**, on the **Connections** tab, lists agents that speak the Agent Client Protocol: the Codex ACP, Claude Code ACP and Antigravity ACP presets, or a command of your own. **Check** starts the agent once in a bubblewrap sandbox on Linux and reads only its handshake, with no sign-in, session or prompt. A role's **Run by** setting in the team editor hands a review role to a ready agent: it reads a fixed, read-only snapshot of the files, and Corral marks its model requests as an *External agent unobserved area*. Writing through Corral needs a write check the host has verified for that agent version, and no host in this repository provides one yet, so external agents stay read-only.

![The flow graph of the Feature template](docs/assets/readme/flow-graph.en.png)

### 4. Prove it in the Brief and open a pull request

The **Brief** in the **Changes** tab is laid out to be read in about a minute. It compares the worktree's starting commit (Base) with its current files (Head):

- **Completion criteria.** Each criterion lists its review findings, the challenge findings linked to it and the checks those findings cite. A criterion adopted in a meeting opens its meeting card, or its first dissent card while dissent remains. There is no automatic pass column.
- **Checks.** Each registered check's latest completed result on Base and on Head, new failures first, then fixes. A side with no result says *not run*.
- **Visual comparison.** For a visual scenario registered in a trusted project, Corral unpacks Base and Head into disposable copies, starts each service on its own loopback port, captures the same route, viewport and theme in a real browser, and measures the share of pixels that differ. If any step cannot be confirmed, the Brief records why and shows no image pair.
- **Charts and diagrams.** Data charts, metric comparisons and diagrams are drawn in the current theme's colors. A diagram node opens its file at that line only after Corral has checked the file and line in that tree.

Every block says where it came from: **Observed · `<sha>`** for a record Corral checked against that tree, **Stale** when the files changed since, and **Agent summary** for a model's own account.

**Copy link to Brief**, in the **Changes** tab's menu, copies a link to `/review/<session>`: a narrow page that holds only the Brief, for reading it in a small window.

A pull request opened through your signed-in GitHub CLI (`gh`) carries sections the server writes from its records, not from a model: `## Testing` from the checks recorded for the head commit, `## Decision` from the adopted meeting decision when the work came from one, and `## Proof Brief` for the head and merge-base trees. Before opening, the server compares the head on GitHub with your commit, refuses a pull request whose remote head moved, and marks what it could not confirm as Stale.

Projects on GitHub can attach the Brief's capture pairs too. **Captures in pull requests**, under **Settings › Project › Folders & tools**, is off by default; it can upload them through `gh` to a dedicated branch of the same GitHub repository or to another GitHub repository. The pull request dialog then shows each pair, where it goes and whether that repository is public, and clearing its box opens the pull request without them.

What a run taught can go back into the harness without a model call:

- **Propose an update.** **Propose an update from this instruction** on a delivered Reins instruction, **Propose an update from these findings** on a criterion in the Brief, and **Propose this change for *role*** where two compared runs differ in that role's instructions each draft an edit and show it as a diff you can change. It can go to the worktree's `AGENTS.md` or a shared skill's `.corral/skills/<name>/SKILL.md`, or become a new version of a Library skill or a new revision of a saved Crew. Runs already started keep what they used.
- **Keep the case.** **Save as regression eval**, beside the same instruction and findings, writes what went wrong and when it passes to `.corral/evals/<id>.json` in the worktree, marked *not run*. Saving it runs nothing.

### 5. Share a replay and preview generated pages safely

- **Replay.** **Export replay** on a finished run (or `pnpm corral export` in a checkout) saves a versioned public record on this device, without request bodies, your messages, local paths or credentials. **Open a replay file** opens it at `/replay` with no server and no model: step through its events to see the run, its executions and results at each point, with the meeting decision it came from and its Brief summary. Nothing is uploaded and no share link is made.
- **A sample with no keys.** A project with no connected model offers **Explore a recorded sample**: a scripted run from a meeting decision through writing and challenge, a fork compared with the original, and the Brief, labeled as recorded without a model.
- **Interactive previews.** A generated page arrives as a card marked *Generated interactive preview (not verification evidence)*. In the desktop app, **Open preview** runs it in an isolated window on its own loopback address, with no app preload, network, popups, downloads or IPC. The browser Studio and replays keep it inert and let you view its source.

## Also in Corral

- **Start with a request.** A conversation needs no team, template or folder first. Leave it on Auto, or choose a Crew when the work calls for a team.
- **Compose Crews.** A Crew opens in Team composition, a list of who does what and whose result each step takes. Draft one with AI from a goal, or start from templates for feature work, bug fixes, refactoring, performance, build and break, adversarial review, technical decisions and research.
- **Keep the tools beside the conversation.** A side panel holds a browser tab you can annotate, open files, changes and results, with a terminal in the bottom dock.
- **Share setup through the repository.** A project's `.corral/` folder can hold Crews (`crews/*.json`), skills (`skills/<name>/SKILL.md`), checks (`checks.json`) and visual scenarios (`scenarios.json`). Nothing loads until you choose **Review and trust** in the project's **Folders & tools** settings, read each definition and command, and trust that exact version. Trusting runs nothing: each check or scenario still needs its own launch trust, and a later change to the folder asks for a new review. From a checkout, `pnpm corral config inspect <dir>` inspects the folder, `pnpm corral verify <dir> --list` lists its checks, `pnpm corral verify <dir> --check <id> --trust-hash <hash>` runs one only when the hash matches the folder, `pnpm corral proof <run-id> --db <path>` prints a run's recorded proof, and `pnpm corral eval list <dir>` lists saved regression evals.
- **Bring your own models.** Sign in with a subscription (ChatGPT, Claude, GitHub Copilot and others), enter an API key, or use an OpenAI-compatible endpoint such as Ollama, LM Studio or OpenRouter. Credentials stay in your user configuration folder, outside the workspace.

## Terms

Corral is the app's name. It names a few of its own parts too, and the [glossary](docs/specs/glossary.md) holds every screen term.

- **Crew**: a saved, reusable team, holding its roles and the order work passes between them.
- **Reins**: the controls for a run in progress. Give it an instruction, pause, resume or stop it, or cancel or restart one step.
- **Worktree**: a separate Git worktree for each conversation, so its runs can change files without touching the project source folder.
- **Harness**: the skills, extensions and tools a role may use, saved as one set.
- **Outrider**: a role that watches another role's work and advises it, without doing the work itself.
- **Brief**: the proof view of a change, with completion criteria and their findings, checks on Base and Head, and before-and-after captures, each with its source.
- **Pi**: the open-source agent runtime ([earendil-works/pi](https://github.com/earendil-works/pi)) that Corral runs each role on; its providers are the ones **Add connection** offers.
- **D&D**: the drag-and-drop flow graph of the team editor, where you place and connect steps by hand. The specs use this short name.

## Download

Download from [Releases](https://github.com/fromiron/corral/releases). The current release predates the workflow above; see the warning at the top.

| System | File | Notes |
|---|---|---|
| Windows x64 | `Corral-<version>-x64-setup.exe` | Installs for the current user |
| Windows x64 | `Corral-<version>-x64-portable.exe` | Runs without installing. It unpacks itself on every launch, so it starts more slowly than the installed app |
| Linux x64 | `Corral-<version>-x86_64.AppImage` | A single file; nothing to install |

There is no macOS release yet. The release workflow now also builds `Corral-<version>-arm64.dmg` and `Corral-<version>-arm64.zip` for Apple Silicon on GitHub's macOS runners, so releases after `0.0.1-alpha.1` will carry them. Without the release owner's Apple Developer ID and notarization credentials they are signed ad hoc only, and Gatekeeper may block them; the release notes say which applies. They have not yet been tried on an Apple Silicon Mac outside CI. `SHA256SUMS.txt` in each release lists the checksum of every file.

**Windows.** The builds are unsigned, so SmartScreen shows "Windows protected your PC". Choose **More info**, then **Run anyway**.

**Linux.** Make the AppImage executable and run it:

```sh
chmod +x Corral-*-x86_64.AppImage
./Corral-*-x86_64.AppImage
```

AppImages need FUSE 2 (`libfuse2`, or `libfuse2t64` on Ubuntu 24.04). Without it, run the file with `--appimage-extract-and-run`.

Without a desktop session bus, in a container or under `xvfb-run` for example, the app prints repeated `Failed to connect to the bus` lines. They are harmless: Corral works, and only the parts that need the bus, such as the launcher badge, are missing.

## First steps

1. Open Corral. It starts its own local server, so Node.js is not needed.
2. Open **Settings → Models**, then choose **Add connection** on the **Connections** tab. [Model connections](docs/guides/models.md) covers each sign-in method.
3. Start a **New conversation** and type a request, or open a **New meeting** to decide with several models first. To work as a team, open **Library → Templates** and start a conversation from a template.
4. To let a run change files, choose **Set up a worktree** in the conversation's **Changes** tab. The setup view it opens shows one next step at a time: link the project's source folder, trust it, then make the worktree. Once the folder is linked and trusted, sending a request can also make the worktree for you. A worktree needs a Git repository; Git is installed separately.

The [quickstart](docs/guides/quickstart.md) walks through each step, from a meeting to a pull request.

![Team templates in the Library](docs/assets/readme/templates.en.png)

## Known limits

- Release builds are Windows x64 and Linux x64, joined by macOS arm64 from the release after `0.0.1-alpha.1`. macOS x64 and arm64 Windows and Linux can be packaged from source on that system but are untested. Windows and Linux builds are unsigned; macOS builds are Developer ID signed and notarized only when the release owner supplies those credentials.
- Releases have no update feed; download new versions from Releases. The desktop app can check for updates only when a release owner builds it against their own HTTPS feed and publishes its update manifests, as the [desktop guide](apps/desktop/README.md) and the [release guide](docs/guides/release.md) describe.
- Data stored by one alpha may not open in the next.
- Pull requests work only with repositories on github.com, through the GitHub CLI (`gh`).
- Meeting participants read code only in a linked and trusted folder.
- External agents need Linux with bubblewrap. They run with no network and an empty home folder, so an agent that calls a hosted model or needs its own sign-in cannot answer from there yet. The Codex reviewer server option, the one path that gives an agent network access, is not set by the desktop app or `pnpm serve`.
- Interactive previews run only in the desktop app, where the isolated window can start.
- Most specs under `docs/specs`, and the testing, release and evaluation guides, are written in Korean.

## Build from source

You need:

- **Node 26.14.0 or a later 26.x.** CI uses the version in [`.node-version`](.node-version). With [fnm](https://github.com/Schniz/fnm), run `fnm install` and then `fnm use` in the repository; both read that file. With [nvm](https://github.com/nvm-sh/nvm), run `nvm install 26.14.0`.
- **pnpm 12.26.0.** Node 26 does not include Corepack, so install it with `npm install -g pnpm@12.26.0`.
- **On Linux, Python 3, `make` and a C++ compiler** such as `g++`. The terminal package `node-pty` has no prebuilt Linux binary, so `pnpm install` compiles it with node-gyp. Windows and macOS use its prebuilt binaries. If `pnpm install` stops at `node-pty`, install these tools and run it again; until it finishes, `pnpm dev` fails with `vite: not found`.
- **A Rust toolchain (`cargo`)** for the desktop package only.

```sh
pnpm install --frozen-lockfile
pnpm dev          # Studio in the browser with simulated agents; edits reload at once
pnpm dev --live   # the same Studio on the local server, which can call connected models
pnpm serve        # production Studio and the local server; open the bootstrap link it prints
pnpm storybook    # components by state, with accessibility checks
pnpm corral export <run-id> --workspace <dir> --out run.json   # a run's public replay record
```

`pnpm dev` and `/demo` run simulated agents only. `pnpm dev --live` prints an `http://localhost:5173/#bootstrap=…` link to open. [apps/desktop](apps/desktop/README.md) explains how to build and package the desktop app, and the [release guide](docs/guides/release.md) how a release is checked and published.

### Checks

```sh
pnpm contracts:check
pnpm deps:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e      # the two core Chromium smoke tests
pnpm release:gate  # everything a release candidate must pass
```

Tests and the release gate never call paid models or search. [Testing](docs/guides/testing.md) says which checks to run when.

## Documentation

Corral is developed spec-first: [`docs/specs`](docs/specs/README.md) is the source of truth for product behavior. Contributors start with [CONTRIBUTING.md](CONTRIBUTING.md), and development agents with [AGENTS.md](AGENTS.md).

| Question | Read |
|---|---|
| What does the product promise, and what is the basic flow? | [Product](docs/specs/product.md), [Workbench](docs/specs/workbench.md) |
| How do meetings, the board and the Crew plan work? | [Meeting whiteboard and plan](docs/specs/features/meeting-whiteboard-plan.md), [Criteria links](docs/specs/features/criteria-links.md) |
| What does a run allow, and how is it steered or forked? | [Execution and safety](docs/specs/execution-and-safety.md), [Reins](docs/specs/features/reins.md), [Fork and breakpoints](docs/specs/features/fork-and-breakpoints.md) |
| What does the Brief show, and what goes into a pull request? | [Proof Brief](docs/specs/features/proof-brief.md), [Pull requests](docs/specs/features/pull-requests.md) |
| How are external agents, interactive previews and replays isolated? | [ACP adapter](docs/specs/features/acp-adapter.md), [Interactive canvas](docs/specs/features/interactive-canvas.md), [Demo and release](docs/specs/features/demo-release.md) |
| How do shared config, harness proposals and regression evals work? | [Shared configuration](docs/specs/features/repo-config.md), [Harness proposals](docs/specs/features/harness-diff.md) |
| Who owns state, execution and permissions? | [Architecture](docs/specs/architecture.md), [Harness contract](docs/specs/harness-contract.md) |
| How do models, reasoning, Skills and the API work? | [Models and resources](docs/specs/models-and-resources.md), [API](docs/specs/api.md) |
| How are models connected, releases made and quality evaluated? | [guides](docs/guides/) |

## Repository layout

| Path | Role |
|---|---|
| `apps/studio`, `packages/react` | Projects, conversations, meetings, the team editor, Reins, the Brief and replay |
| `apps/desktop` | Electron shell, the packaged local runtime and the isolated preview window |
| `apps/server`, `packages/client` | Settings and services, REST/SSE and its client |
| `packages/core`, `packages/contracts` | Coordinator, the plan compiler, contracts and validation |
| `packages/storage-sqlite`, `packages/adapter-pi`, `packages/adapter-acp` | Storage and execution adapters |
| `packages/cli`, `packages/testkit`, `tools/release`, `tests/live` | CLI, test tooling and release checks |

## License

[MIT](LICENSE). Dependency records are in [docs/dependency-lock.json](docs/dependency-lock.json). Notices for third-party code are in [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) and in each bundled directory.

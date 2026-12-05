<p align="center">
  <img src="apps/desktop/build/icon.png" width="88" alt="">
</p>

<h1 align="center">Corral</h1>

<p align="center">
  A local-first AI workbench. Send a request, let the run work in its own Git worktree, steer it with Reins, and open a pull request backed by its checks.
</p>

<p align="center">
  English · <a href="README.ko.md">한국어</a>
</p>

> [!WARNING]
> **Alpha.** `0.0.1-alpha.1` is the first public build. It is unsigned and has no auto-update, and a later alpha may store data in a way this one cannot read.

![A Crew open in Team composition: the request and its completion criteria, a design step, an implementation and verification loop, and the final result](docs/assets/readme/team-composition.en.png)

## What Corral does

- **Start with a request.** A conversation needs no team, template or folder first. Leave it on Auto, or choose a [Crew](#terms) when the work calls for a team.
- **Let each run work in a [worktree](#terms).** On a linked and trusted Git folder, sending a request first makes the conversation's worktree and runs the project's setup command, so the run changes files without touching your source folder. Choose Read only instead to let a run read the folder where it is.
- **Watch and steer runs with [Reins](#terms).** The run record shows each step, tool call and model request as it happens. Pause, resume or stop a run, cancel or restart a single step, and send a message that joins the current step, interrupts it, or waits as the next request. A finished Crew run can be run again from one of its steps, with the files of that moment or of now, and compared with the original.
- **Prove the change before it leaves.** Completion criteria sit beside the run, with each review's findings and each [Outrider](#terms)'s advice placed on the criterion they point to. Registered checks run in the worktree, changes are reviewed file by file, and a pull request opened through your signed-in GitHub CLI carries the check results recorded for its own commit.
- **Compose Crews.** A Crew opens in Team composition, a list of who does what and whose result each step takes. **Edit flow** opens the flow graph, where you place and connect steps, loops, review decisions and the final result by hand. Draft a Crew with AI from a goal, or start from templates for feature work, bug fixes, refactoring, performance, adversarial review, technical decisions and research.
- **Keep the tools beside the conversation.** A side panel holds a browser tab you can annotate, open files, changes and results, with a terminal below.
- **Bring your own models.** Sign in with a subscription (ChatGPT, Claude, GitHub Copilot and others), enter an API key, or use an OpenAI-compatible endpoint such as Ollama, LM Studio or OpenRouter. Credentials stay in your user configuration folder, outside the workspace.

![The flow graph of the Feature template](docs/assets/readme/flow-graph.en.png)

## Terms

Corral is the app's name. It names a few of its own parts too, and the [glossary](docs/specs/glossary.md) holds every screen term.

- **Crew**: a saved, reusable team, holding its roles and the order work passes between them.
- **Reins**: the controls for a run in progress. Give it an instruction, pause, resume or stop it, or cancel or restart one step.
- **Worktree**: a separate Git worktree for each conversation, so its runs can change files without touching the project source folder.
- **Harness**: the skills, extensions and tools a role may use, saved as one set.
- **Outrider**: a role that watches another role's work and advises it, without doing the work itself.
- **Pi**: the open-source agent runtime ([earendil-works/pi](https://github.com/earendil-works/pi)) that Corral runs each role on; its providers are the ones **Add connection** offers.
- **D&D**: the drag-and-drop flow graph of the team editor, where you place and connect steps by hand. The specs use this short name.

## Download

Download from [Releases](https://github.com/fromiron/corral/releases).

| System | File | Notes |
|---|---|---|
| Windows x64 | `Corral-<version>-x64-setup.exe` | Installs for the current user |
| Windows x64 | `Corral-<version>-x64-portable.exe` | Runs without installing. It unpacks itself on every launch, so it starts more slowly than the installed app |
| Linux x64 | `Corral-<version>-x86_64.AppImage` | A single file; nothing to install |

There is no macOS build yet. `SHA256SUMS.txt` in each release lists the checksum of every file.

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
3. Start a **New conversation** and type a request. To work as a team, open **Library → Templates** and start a conversation from a template.
4. To let a run change files, choose **Set up a worktree** in the conversation's **Changes** tab. The setup view it opens shows one next step at a time: link the project's source folder, trust it, then make the worktree. Once the folder is linked and trusted, sending a request can also make the worktree for you. A worktree needs a Git repository; Git is installed separately.

The [quickstart](docs/guides/quickstart.md) walks through each step.

![Team templates in the Library](docs/assets/readme/templates.en.png)

## Known limits

- Windows x64 and Linux x64 only. arm64 and macOS build from source but are untested.
- The builds are unsigned and there is no update feed; download new versions from Releases.
- Data stored by one alpha may not open in the next.
- Pull requests work only with repositories on github.com.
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
| Who owns state, execution and permissions? | [Architecture](docs/specs/architecture.md), [Execution and safety](docs/specs/execution-and-safety.md) |
| How do models, reasoning, Skills and the API work? | [Models and resources](docs/specs/models-and-resources.md), [API](docs/specs/api.md) |
| What are the acceptance criteria of a feature? | [features](docs/specs/features/) |
| How are models connected, releases made and quality evaluated? | [guides](docs/guides/) |

## Repository layout

| Path | Role |
|---|---|
| `apps/studio`, `packages/react` | Projects, conversations, the team editor, Reins and results |
| `apps/desktop` | Electron shell and the packaged local runtime |
| `apps/server`, `packages/client` | Settings and services, REST/SSE and its client |
| `packages/core`, `packages/contracts` | Coordinator, contracts and validation |
| `packages/storage-sqlite`, `packages/adapter-pi` | Storage and execution adapters |
| `packages/cli`, `packages/testkit`, `tools/release`, `tests/live` | CLI, test tooling and release checks |

## License

[MIT](LICENSE). Dependency records are in [docs/dependency-lock.json](docs/dependency-lock.json). Notices for third-party code are in [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES) and in each bundled directory.

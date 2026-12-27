# Corral desktop

The desktop app serves Studio on loopback. The server, SQLite and model workers run with the bundled Node executable, independently of Electron’s Node ABI. The renderer uses an [isolated preload](src/preload.cjs). See the [desktop contract](../../docs/specs/desktop-contract.md) for the native bridge, browser tabs and preview isolation.

## Use the bundled CLI

Choose **Settings → About → Add to PATH**. Open a new terminal and run `corral --help`. The CLI works after you quit the desktop app. **Remove from PATH** removes the installation Corral manages. See the [CLI guide](../../packages/cli/README.md) for workspace selection, simulated runs and approvals.

## Build and package

Build on the target OS and architecture. Use the exact [Node version](../../.node-version) with its LICENSE beside the executable or one directory above it, the [pinned pnpm](../../package.json), and Rust 1.96 or later with Cargo. The [code helper](../../packages/code-intelligence/helper/Cargo.toml) needs this toolchain for the grep crates. Run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
node apps/desktop/node_modules/electron/install.js
pnpm --filter @corral/studio build
pnpm --filter @corral/desktop prepare:runtime
pnpm --filter @corral/desktop dev
```

The [workspace policy](../../pnpm-workspace.yaml) allows the pinned `node-pty` install script. The separate Electron installer downloads its binary. Use pnpm’s JavaScript or native entry point. The staging script rejects Windows `.cmd` and `.bat` wrappers as package-manager entry points.

[Runtime preparation](scripts/prepare.ts) replaces `apps/desktop/staging/` and `apps/desktop/dist/`. It deploys production server dependencies offline from the pnpm store, builds both Rust helpers with `cargo build --release --locked`, and stages Node, the CLI, Studio, assets and licenses. The offline flag applies to pnpm deployment only.

Keep source manifests byte-for-byte intact. Staged copies can share hard links with the checkout. Replace staged manifests before editing them. The physical, hoisted runtime must contain no symlinks or junctions. Preparation checks native modules, helpers and workers, then records the host and Node version in `staging/runtime.json`.

After closing the development app, run `pnpm --filter @corral/desktop package`. Add `--dir` for an unpacked app. An explicit `--arch` must match the host. The [packager](scripts/package.ts) checks the staged runtime and always uses `--publish never`. Find artifacts in `apps/desktop/release/`.

The packager accepts x64 and arm64 hosts for Windows (portable EXE and per-user NSIS installer), macOS (DMG and ZIP) and Linux (AppImage). See [Releases](https://github.com/fromiron/corral/releases) for the builds actually published. Signing and notarization require the release owner’s credentials.

## Check a packaged build

Rebuild Studio when it changes, then prepare and package again after any change to bundled sources. Use the actual artifact name for your architecture. The examples below target x64.

On Windows, time the portable executable with a fresh profile. It extracts into a new temporary directory on each launch. Check the [NSIS installation, startup and removal](../../.github/workflows/windows-distribution.yml) separately.

```powershell
$version = (Get-Content -Raw apps/desktop/package.json | ConvertFrom-Json).version
pnpm --filter @corral/desktop exec node scripts/app-smoke.ts "release/Corral-$version-x64-portable.exe"
```

On Linux, time the AppImage with the same startup check. It needs a display. CI uses `xvfb-run`. If FUSE 2 is unavailable, you can launch the AppImage manually with `--appimage-extract-and-run`.

```sh
version=$(node -p "require('./apps/desktop/package.json').version")
pnpm --filter @corral/desktop exec node scripts/app-smoke.ts "release/Corral-$version-x86_64.AppImage"
```

For the longer Linux lifecycle check, choose the prepared development app or pass the packaged AppImage.

Use a display with a window manager so the check can maximize the window. If FUSE mounting is blocked, run the packaged check with `APPIMAGE_EXTRACT_AND_RUN=1`, `NO_CLEANUP=1` and a private temporary `TMPDIR`. The second launch otherwise removes files still in use by the first. Remove that temporary directory after both instances exit.

```sh
pnpm --filter @corral/desktop exec node scripts/smoke.ts
pnpm --filter @corral/desktop exec node scripts/smoke.ts "release/Corral-$version-x86_64.AppImage"
```

[The lifecycle check](scripts/smoke.ts) uses Linux process inspection, temporary data, simulated conversations and scripted native dialogs. It removes host Node and package managers from the app’s PATH. It exercises SQLite history, route, draft and theme restoration, a second launch, both quit decisions during work, server and renderer failure, startup retry and workspace switching. Check the macOS app on target hardware separately.

## Arch Linux

The [AUR package template](aur/PKGBUILD) for `corral-desktop-bin` unpacks the AppImage into `/opt/corral-desktop` so it runs without FUSE. Start it with `corral-desktop`.

The [release workflow](../../docs/guides/release.md#aur-패키지) updates the version and checksums in a temporary copy. Run `makepkg -f` in that copy to check it locally. If you already have the matching AppImage, point `SRCDEST` to its directory.

## Workspace and background tasks

The desktop executable accepts `--data-dir=<absolute path>` to change the parent of `playbook-profile/`. A relative path falls back to Electron’s default user data location. The default workspace is `workspaces/default/` under that profile. Select another in Settings. Each workspace has its own `.corral-state/` database and configuration. Only one desktop instance can own a profile and one server can own a workspace. Install Git and the executables used by your project checks separately.

On macOS and Linux, the packaged app looks for project commands on the inherited PATH first. It appends existing standard directories, including `/opt/homebrew/bin` on macOS, `/usr/local/bin` and `~/.local/bin`.

When you open Corral from a launcher, it asks your interactive login shell for PATH once at startup to find tools installed through version managers. The lookup runs in the background while the window and server start. A project command requested immediately after launch may wait for the lookup to finish. Corral ignores stdout and stderr and keeps the initial search path if the shell fails or takes longer than 2.5 seconds. Restarting the server or switching workspaces reuses the same result.

Terminal launches and development servers skip the shell lookup. Windows uses its inherited environment. This lookup does not edit your shell files or install commands. [Add to PATH](#use-the-bundled-cli) controls how a terminal finds the Corral CLI.

**Settings → General → Automatically resume interrupted runs** is on for new databases. An eligible interruption can start a **new linked run** from a saved checkpoint and incur further model charges. The original stays interrupted. Use **Open previous run** or **Open continued run** to inspect the pair. Corral leaves requests waiting for a person alone and respects explicit stops. The recovery record explains a skipped restart.

In the native **Background** menu, closing to tray is off by default and requires a working tray. The app keeps the machine awake during active work by default. Keeping it awake while paused or awaiting input is a separate choice. These preferences persist in `desktop.json`. Select a tray entry to open its conversation or confirm cancellation.

Quit and workspace changes ask for confirmation during active work. If the server cannot confirm cleanup within 15 seconds, the app stays open and retains ownership of the workspace.

## Optional web search

Launch the desktop executable with `--allow-live-search` to let live conversations and meeting participants send queries to external search providers. `--mock-only` starts without model connections and disables live search. Search is also off when the search flag is absent.

The bundled Ketch CLI uses its default provider chain without a key. For Brave only, set `KETCH_BRAVE_API_KEY` or `BRAVE_SEARCH_API_KEY`. The first takes priority. Monitor live usage, since meetings have no default cumulative request budget. See the [model and search contract](../../docs/specs/llm-runtime.md).

## Updates

No feed is configured by default. To package for an existing feed, supply `CORRAL_UPDATE_URL` as an HTTPS URL with no credentials, query or fragment. `CORRAL_UPDATE_CHANNEL` defaults to `latest`. Windows also requires `CORRAL_UPDATE_PUBLISHER` matching the certificate publisher. Sign and upload separately. Use the [pinned updater](package.json) and [electron-builder update documentation](https://www.electron.build/v26/docs/features/auto-update/).

The [compatibility check](src/update-policy.ts) requires the manifest to include `0.1` in `corralSchemaVersions`, a `corralStorage` range with `minVersion` and `maxVersion` covering the active SQLite `PRAGMA user_version`, and a nonempty `files` list with HTTPS-resolvable URLs and SHA-512 digests. Corral checks compatibility before offering download and again before installation.

Use **Help → Check for updates**, then **Download** and **Restart to apply**. Automatic download, install on quit, downgrades and web installers are disabled. The portable EXE cannot install NSIS updates.

Save edits and finish active work before restarting. Once the server stops accepting work, it backs up the database, workspace configuration and version metadata under `.corral-state/update-backups/<id>/`. A failed backup aborts the restart and reopens the server to requests. Choose **File → Show update backups**, quit Corral and restore a compatible database and configuration together if recovery is needed.

## Keyboard shortcuts

**Settings → Shortcuts** edits the commands used by the palette and native menu. Browser and desktop bindings are separate. Capture suspends native accelerators. Corral ignores shortcuts during IME composition and rejects conflicts, editing shortcuts and OS-reserved combinations.

## Previews and browser tabs

Ordinary browser tabs keep browsing data per project. Preview tabs use separate, temporary storage and can only access the authorized preview origin. Closing the lease or stopping the local server closes the preview. These restrictions apply to the view. A project server can still access files and the network under its OS account. Review the command before starting it.


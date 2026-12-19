# Corral desktop

Corral serves Studio from a local server that listens on the loopback interface. The server,
SQLite and Pi child processes use the bundled Node runtime independently of Electron’s Node ABI.
The renderer has Node integration disabled. The [isolated preload](src/preload.cjs) exposes
specific operations such as selecting a workspace, opening a worktree in an editor and managing
[browser tabs](../../docs/specs/features/browser-tab.md).

## Use the bundled CLI

Open **Settings → About → Add to PATH**, then run `corral --help` in a new terminal.
The command uses the bundled Node runtime and works after you quit the desktop app.
**Remove from PATH** removes the link Corral installed. See the
[CLI guide](../../packages/cli/README.md) for workspaces, simulated runs and approvals.

## Build and package

Use the Node version in [`.node-version`](../../.node-version), the pnpm version in
[`package.json`](../../package.json) and a Rust toolchain with Cargo for the local AI and
code analysis helpers.

```sh
pnpm install --frozen-lockfile
node apps/desktop/node_modules/electron/install.js
pnpm --filter @corral/studio build
pnpm --filter @corral/desktop prepare:runtime
pnpm --filter @corral/desktop dev
pnpm --filter @corral/desktop package
```

Find the artifacts in `apps/desktop/release/`. Electron’s installer downloads the official binary.
The repository’s pnpm policy blocks other dependency lifecycle scripts.

`prepare:runtime` deploys production server dependencies offline into a physical hoisted tree.
It compiles the internal TypeScript exports and worker URLs, copies assets and licenses, and
creates executable shims on every OS. Source manifests must remain byte-for-byte unchanged
because deployment copies can share hard-linked inodes. Preparation and packaging reject
symlinks and junctions so the installed app cannot refer back to the build directory.

Package on the target OS and architecture. The builder accepts Windows x64/arm64
(portable EXE and per-user NSIS installer), macOS x64/arm64 (DMG and ZIP), and Linux
x64/arm64 (AppImage). Check [Releases](https://github.com/fromiron/corral/releases) for
published packages.
`prepare:runtime` copies the host Node executable (`node.exe` on Windows), builds both Rust
helpers with `cargo build --release --locked`, and stages the CLI and Studio. It checks
native modules, both helpers and the Pi workers, then records the OS, architecture and
Node version in `staging/runtime.json`. Packaging rejects a mismatched host.

`pnpm --filter @corral/desktop package --dir` creates an unpacked app for local validation.
The script accepts no cross-build target switches. Signing and notarization require the
release owner’s credentials.

## Check a packaged build

Run these examples from the repository root. The local build is unsigned. Verify the NSIS
installer on Windows and the macOS app on the target hardware separately.

On Windows, the portable launcher uses NSIS to extract files into a temporary
folder unique to each launch. To time a cold start, run the portable executable through
the Studio smoke check with a fresh profile.

```powershell
$version = (Get-Content -Raw apps/desktop/package.json | ConvertFrom-Json).version
pnpm --filter @corral/desktop exec node scripts/app-smoke.ts "release/Corral-$version-x64-portable.exe"
```

The same check times a Linux AppImage. CI runs it under `xvfb-run`.

```sh
version=$(node -p "require('./apps/desktop/package.json').version")
pnpm --filter @corral/desktop exec node scripts/app-smoke.ts "release/Corral-$version-x86_64.AppImage"
```

On Linux, run the existing isolated smoke workflow with host Node and package managers removed
from the app's `PATH`.

```sh
pnpm --filter @corral/desktop exec node scripts/smoke.ts
version=$(node -p "require('./apps/desktop/package.json').version")
pnpm --filter @corral/desktop exec node scripts/smoke.ts "release/Corral-$version-x86_64.AppImage"
```

This Linux smoke check uses Linux-specific process inspection. It creates temporary app data
and starts a simulated conversation. It checks SQLite history,
route/draft/theme restoration, single-instance behavior, both active-run quit decisions,
server and renderer process failure/recovery, failed-startup retry, and opening an existing
workspace. It exercises the app lifecycle with fixed answers to native dialogs and keeps test
data separate from your workspace. It uses no model credentials or paid model calls. Rebuild
and rerun the smoke check after changing bundled sources. If FUSE 2 is unavailable, launch
the AppImage with `--appimage-extract-and-run`.

## Arch Linux

The [AUR package template](aur/PKGBUILD) for `corral-desktop-bin` unpacks the AppImage
into `/opt/corral-desktop`, so it runs without FUSE. Launch the app with `corral-desktop`.
The `corral` package in the AUR belongs to the Pony package manager.

The [release workflow](../../docs/guides/release.md#aur-패키지) updates the version and
checksums in a temporary copy of the template. To check that copy locally, run
`makepkg -f` in its directory. If you have already downloaded the matching AppImage,
set `SRCDEST` to the directory containing it.

## Workspace and background tasks

Corral creates `playbook-profile/` under Electron's per-user app data directory or the absolute
folder selected with `--data-dir`. The default workspace is `workspaces/default/` inside that
profile. You can select another workspace in Settings. Each workspace stores its private
database and configuration in `.corral-state/`. The app leaves earlier data in place and starts
with a fresh profile. There is one desktop instance per profile and a separate server ownership
lock per workspace.
Active runs require confirmation before quit or workspace changes.
Interrupted runs are not resumed automatically. Git and the executables in user-configured
verification commands are installed separately.

The native **Background** menu controls closing to tray, keeping the machine awake during
work, and whether paused/input-waiting work should also keep it awake. Closing to tray is
off by default. **Quit** still asks for confirmation during active work. These choices persist in
`desktop.json`. A missing OS tray disables closing to tray so a window cannot become
unreachable. The tray lists current runs from the Coordinator. Select a run to open its
conversation or confirm cancellation to send the regular revision-checked Coordinator command.
Multiple running sessions share one app-suspension blocker, released when no eligible work
remains or on exit.

Shutdown asks the bundled server to finish its cleanup. If cleanup does not complete within
15 seconds, the desktop stays open and reports that shutdown has stalled.

## Optional web search

Start the desktop executable with `--allow-live-search` to let live chat and
meeting participants look up public sources on demand. A search sends its query
to external providers. The packaged server runs the pinned Ketch CLI directly,
with no login, plugin installation or PATH lookup. With no key it uses Ketch's
default provider chain. Set `KETCH_BRAVE_API_KEY` or the existing
`BRAVE_SEARCH_API_KEY` to use only Brave through Ketch. Web search stays off in
mock mode and when the flag is absent. The [search contract](../../docs/specs/features/web-research.md)
covers permissions and source handling. By default, searches and model calls in a meeting
have no cumulative request limit.

## Updates

Updates use pinned `electron-updater` 6.8.11 (MIT), compatible with builder 26
NSIS/AppImage/macOS targets and isolated from the server's Node ABI. It declares no Node or
Electron peer version constraint. Desktop checks use the versions pinned in
[`package.json`](package.json).
[Official v26 updater documentation](https://www.electron.build/v26/docs/features/auto-update/)
describes the platform targets, generated metadata and explicit download/install APIs.

No feed is selected by default. A release owner can build against an existing HTTPS feed
with `CORRAL_UPDATE_URL`, optional `CORRAL_UPDATE_CHANNEL` (default `latest`), and, on Windows,
the exact `CORRAL_UPDATE_PUBLISHER` certificate publisher name. The wrapper passes these to
electron-builder's standard publish configuration but always uses `--publish never`.
The owner must sign and upload the release separately. Its update manifest must include
`corralSchemaVersions: ['0.1']` and `corralStorage: { minVersion, maxVersion }` describing the
actual supported SQLite `PRAGMA user_version` range. The sidecar reads the active database
version, and the desktop checks it before download eligibility and again before install.
Corral refuses an update that lacks storage compatibility metadata.

Help exposes separate **Check for updates**, **Download**, and **Restart to apply** actions.
Background download, install-on-quit, downgrades and web installers are disabled. The standard
updater verifies download hashes and configured publisher signatures. Portable EXEs do not
offer NSIS updates. Before restarting, native windows stop accepting input, existing
before-unload handlers reject unsaved edits, and the server atomically refuses shutdown if
a work request or a mutation is in flight. No release feed/account was
supplied for live download/signature/install verification.

After the server has stopped accepting new work, it saves an online SQLite backup and
the workspace configuration under `.corral-state/update-backups/<id>/`, together with wire and
storage version metadata. A failed backup aborts the restart and restores admission.
**File → Show update backups** opens that directory. To recover a workspace, quit Corral
and manually restore a compatible backup of the database and configuration.

## Keyboard shortcuts

**Settings → Shortcuts** edits the same command IDs used by the palette and native menu.
Browser and desktop bindings are stored separately. Corral rejects conflicting, editing and
OS-reserved shortcuts and ignores keys during IME composition. Capture temporarily suspends
native accelerators. Reset restores the default table.

## Previews and browser tabs

File/app previews opened from Studio use a separate ephemeral `WebContentsView` with no app
preload, Node integration or app cookie storage. The desktop resolves the session/lease through
its private sidecar IPC before opening it. Credentials for the preview proxy stay out of the
renderer bridge. HTTP and WebSocket requests are restricted to that lease's origin, popups and
device permissions are denied, and revocation or local-server shutdown closes the surface.
The server process still has the file and network access its OS account permits.

[Browser tabs](../../docs/specs/features/browser-tab.md) are `WebContentsView`s in the app window,
one per tab, with no preload and no Corral IPC. An ordinary page uses its project's persistent
partition (`persist:corral-browser-…`). Each preview tab gets a fresh in-memory partition
under the same lease rules as the preview above. Corral keeps a permissions file per project
in `userData/browser`. When a project is removed, Corral deletes its partition folder at the
next start.


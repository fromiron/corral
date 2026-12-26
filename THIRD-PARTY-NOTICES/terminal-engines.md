# Workbench terminal engines

The [server manifest](../apps/server/package.json) pins the native PTY. The [Studio manifest](../apps/studio/package.json) pins the renderer and its geometry addon.

| Package | Exact version | License and copied notice | Owner / runtime |
|---|---|---|---|
| node-pty | 1.1.0 | MIT, `node-pty-LICENSE` | Microsoft, server/bundled Node sidecar only |
| @xterm/xterm | 6.0.0 | MIT, `xterm-LICENSE` | xterm.js maintainers, browser renderer |
| @xterm/addon-fit | 0.11.0 | MIT, `xterm-addon-fit-LICENSE` | xterm.js maintainers, browser geometry addon |

- Exact registry integrity, publication dates, engines/peer facts and consumers are in `docs/dependency-lock.json`. None declares a Node or React peer range. xterm and addon-fit were published from upstream commit `f447274f430fd22513f6adbf9862d19524471c04`.
- The [workspace build policy](../pnpm-workspace.yaml) allows the install script for the reviewed `node-pty` version. The [lockfile](../pnpm-lock.yaml) pins its `node-addon-api` dependency. Build the native binding with the [pinned Node version](../.node-version). The server runs on that bundled Node ABI, so [desktop packaging](../apps/desktop/package.json) sets `npmRebuild` to `false`.
- Installed public entries: node-pty `lib/index.js` / `typings/node-pty.d.ts`; xterm `lib/xterm.mjs`, `typings/xterm.d.ts`, `css/xterm.css`; addon-fit `lib/addon-fit.mjs` / `typings/addon-fit.d.ts`. No headless, serialize, clipboard or web-links addon is added.
- A PTY inherits host permissions even when it starts in a working copy. Treat terminal output as untrusted. [Studio's xterm integration](../apps/studio/src/workbench/terminals/xterm.ts) intercepts clipboard and hyperlink escape sequences. Terminal output must never trigger commands or open URLs automatically.
- Linux native loading, shell input, 101x37 resize and exit are checked from the physical deployed server by `apps/desktop/scripts/check-runtime.mjs`. Non-Linux execution and installed-window behavior require their own platform evidence; Linux success does not establish them.

Official sources:

- https://github.com/microsoft/node-pty/blob/v1.1.0/README.md
- https://github.com/xtermjs/xterm.js/releases/tag/6.0.0
- https://xtermjs.org/docs/guides/using-addons/
- https://xtermjs.org/docs/guides/security/

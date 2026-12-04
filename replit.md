# Running Corral on Replit

The Run button starts the existing browser-only demo with simulated agents.
It does not start the local model server or call paid providers. The Electron
desktop app is not started in the browser preview.

## First-time dependency installation

The imported Node 20 module bootstraps the project's pinned Node 26.14.0 and
pnpm 12.26.0 into `tools/replit/node_modules`. The `libgcc` Nix dependency
supplies the runtime's required `libatomic.so.1`.

```sh
npm_config_manage_package_manager_versions=false pnpm --dir tools/replit install --ignore-workspace
export PATH="$PWD/tools/replit/node_modules/.bin:$PATH"
pnpm install --frozen-lockfile
```

The helper package is separate from the existing workspace and does not change
its package versions or root lockfile.

## Start

Use Run, or:

```sh
bash tools/replit/start.sh
```

Vite listens on `0.0.0.0:5000`. In Replit it accepts proxied preview hosts;
outside Replit its normal host restrictions apply. The original `pnpm dev`
command and local desktop setup are unchanged.

For other project commands, first export the PATH shown above. See README.md
for the full command list. Live model connections and desktop capabilities
require separate setup.

## Live server preview

The Run button remains on the browser-only simulated demo. To opt in to the local
server and model sign-in flow, choose the **Start live AI** workflow. It serves
Studio through the Replit preview on port 5000 and proxies `/api` requests to
the loopback server. The server prints a one-time-per-process bootstrap link
using the Replit preview domain; open it to create a browser session.

Live mode does not make a model request on startup. Runs remain simulated until
you select live mode in the app, and any provider sign-in or credentials stay
inside the app's server-side credential boundary. The live launcher keeps the
server's user credential directory outside the project even when Replit sets
`XDG_CONFIG_HOME` to a folder inside it.

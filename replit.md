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
require separate setup; this configuration only runs the simulated demo.

# PI-Desktop runtime port

Derived from vastsa/pi-desktop, commit 1a812ed7b84e0bd1b117080eb4e51c76eba35d48, LGPL version 3. Original copyright notices and LGPL terms apply.

Sources: packages/agent-runtime/src/stream-coalescer.ts, context-budget.ts, request-usage.ts, fixed-tool-declarations.ts, session-affinity.ts; packages/shared/src/message-stream.ts.

Corral changes: use Pi stream events instead of UI envelopes, reconstruct text/thinking/tool arguments at the receiver, bound buffered deltas, inject time/IDs, and connect policy and accounting through the host. Source files in src/ are the corresponding modified sources. No Cordis, Electron or Rust runtime is imported.

The server loads `@corral/pi-runtime-port` separately, so you can replace it with an interface-compatible JavaScript build. Studio bundles the environment-neutral budget module. Rebuild the browser bundle to use a modified copy of that module.

Desktop preparation compiles deployed TypeScript to JavaScript. It ships the application and modified library sources, lockfile, patches and build scripts under `runtime/corresponding-source/corral`. The adjacent `runtime/corresponding-source/manifest.json` records source checksums under `files`. Its `links` map records each source symlink and target so you can recreate the links in the extracted tree.

## Rebuild with a modified library

Run the commands from `runtime/corresponding-source/corral` on the target OS and architecture. Use the Node version in [`.node-version`](../../.node-version), the pnpm version in [`package.json`](../../package.json) and a Rust toolchain with Cargo. If the extracted copy has no Git index, initialize one there with `git init` and `git add .`.

```sh
pnpm install --frozen-lockfile
node apps/desktop/node_modules/electron/install.js
pnpm --filter @corral/studio build
pnpm --filter @corral/desktop prepare:runtime
pnpm --filter @corral/desktop package
```

These steps build the modified application and library from the supplied sources. See the [desktop build guide](../../apps/desktop/README.md) for platform requirements. Modifications and reverse engineering for debugging this library are permitted. See [LICENSE](LICENSE) (LGPLv3), [COPYING](COPYING) (GPLv3), and [PORTING.md](PORTING.md).

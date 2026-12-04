---
name: Replit runtime setup
description: Environment-specific constraints when starting the imported Corral project on Replit
---

Keep the repository's pinned Node and pnpm versions instead of downgrading its dependencies to fit the imported environment.

**Why:** The available Replit Node modules did not include the required Node 26. The npm-distributed Node binary also required the Nix `libgcc` package to load `libatomic.so.1`.

**How to apply:** Use the isolated bootstrap package documented in `replit.md`; do not add runtime bootstrap dependencies to the application workspace.

When passing Vite flags on pnpm 12, use the Replit start command rather than forwarding flags through the existing demo launcher.

**Why:** The original launcher inserted an extra `--`, causing Vite to ignore host and port flags and bind its default localhost port instead.

**How to apply:** Keep the original local-development launcher unchanged unless explicitly asked to fix it; validate both the actual bound port and the external preview mapping.

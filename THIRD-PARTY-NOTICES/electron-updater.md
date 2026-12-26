# electron-updater

- [The desktop manifest](../apps/desktop/package.json) pins the runtime dependency `electron-updater` and the Electron and electron-builder versions.
- The MIT license text is in `electron-updater-LICENSE`.
- Source: https://github.com/electron-userland/electron-builder/tree/master/packages/electron-updater
- Official integration documentation: https://www.electron.build/v26/docs/features/auto-update/
- [Packaging](../apps/desktop/scripts/package.ts) reads the owner's feed configuration. The package itself supplies no feed or signing credentials.
- The [updater](../apps/desktop/src/updater.ts) runs in Electron's main process, independently of the server Node ABI. It checks NSIS, macOS and AppImage updates for compatibility and integrity metadata. Downloads and installation require explicit actions.

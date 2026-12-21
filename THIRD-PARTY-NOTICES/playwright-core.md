# Playwright Core

The [server](../apps/server/package.json) uses Playwright for browser automation. The [Studio test runner](../apps/studio/package.json) pins Playwright Core directly. The Playwright MCP backend has its own dependencies in the [lockfile](../pnpm-lock.yaml). See the [dependency record](../docs/dependency-lock.json) for versions, integrity, engine requirements and the reviewed prereleases.

Microsoft distributes Playwright Core under Apache-2.0. This directory preserves the package's [license](playwright-core-LICENSE), [notice](playwright-core-NOTICE) and [third-party notices](playwright-core-ThirdPartyNotices.txt).

- [Playwright source](https://github.com/microsoft/playwright)
- [Registry metadata](https://registry.npmjs.org/playwright-core)
- [Chromium debugging connection](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp)

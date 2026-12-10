import { readFileSync } from 'node:fs';
import { createRequire, findPackageJSON } from 'node:module';
import { dirname, join } from 'node:path';
import { storybookTest } from '@storybook/addon-vitest/vitest-plugin';
import { playwright } from '@vitest/browser-playwright';
import { defineProject } from 'vitest/config';

const studioPackage = new URL('../../apps/studio/package.json', import.meta.url);
const studioRequire = createRequire(studioPackage);
const diffManifest = findPackageJSON('@pierre/diffs', studioPackage)!;
const diffExports = JSON.parse(readFileSync(diffManifest, 'utf8')).exports as Record<
  string,
  { import: string }
>;

// Every story renders in Chromium and must pass the a11y addon's axe checks.
export default defineProject({
  optimizeDeps: {
    include: [
      'react-markdown',
      '@base-ui/react/select',
      'lucide-react',
      studioRequire.resolve('@tanstack/react-router'),
      ...['.', './react'].map((entry) => join(dirname(diffManifest), diffExports[entry]!.import)),
      'zustand/react/shallow',
    ],
  },
  plugins: [storybookTest({ configDir: join(import.meta.dirname, '.storybook') })],
  test: {
    name: 'storybook',
    testTimeout: 60_000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
    },
  },
});

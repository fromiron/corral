// pnpm storybook:themes: runs every Storybook story, with its accessibility checks (contrast
// included), once in light, once in dark and once in each built-in theme. A QA procedure for
// changes to tokens or themes; it is not part of `pnpm test`.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { BUILTIN_THEMES } from '../../apps/studio/src/workbench/themes/builtin.ts';

const root = join(import.meta.dirname, '..', '..');
const appearances = ['light', 'dark', ...BUILTIN_THEMES.map((theme) => `builtin:${theme.id}`)];
const only = process.argv.slice(2);
const unknown = only.filter((name) => !appearances.includes(name));
if (unknown.length) {
  console.error(
    `Unknown appearance: ${unknown.join(', ')}. Choose from: ${appearances.join(', ')}`,
  );
  process.exit(1);
}
const failed: string[] = [];
for (const appearance of appearances.filter((name) => !only.length || only.includes(name))) {
  console.log(`\n▶ ${appearance}`);
  const run = spawnSync(
    'pnpm',
    ['exec', 'vitest', 'run', '--config', 'vitest.storybook.config.ts'],
    {
      cwd: join(root, 'packages/react'),
      env: { ...process.env, VITE_STORY_APPEARANCE: appearance },
      stdio: 'inherit',
    },
  );
  if (run.status !== 0) failed.push(appearance);
}
console.log(failed.length ? `\nFailed in: ${failed.join(', ')}` : '\nEvery appearance passed.');
process.exit(failed.length ? 1 : 0);

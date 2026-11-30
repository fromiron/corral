import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

// docs/guides/testing.md, pnpm storybook:themes: a name it does not know runs nothing, so it
// fails instead of reporting that every appearance passed.
test('an appearance name the theme QA does not know fails before running any story', () => {
  const run = spawnSync(
    process.execPath,
    [join(import.meta.dirname, 'themes.ts'), 'builtin:nope'],
    {
      encoding: 'utf8',
    },
  );
  assert.equal(run.status, 1);
  assert.match(run.stderr, /builtin:nope/);
  assert.doesNotMatch(run.stdout, /Every appearance passed/);
});

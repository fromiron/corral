import { expect, it } from 'vitest';
import { appendCheck, appendChecks, parseChecks } from './checkDraft.ts';

it('appends one line that reads back as the same command and leaves the draft as written', () => {
  const candidate = { name: 'test:unit', argv: ['node', '-e', `say "it's"`, "'x", '--a=b'] };
  const added = appendCheck('Broken line\n  Lint = pnpm lint', candidate);
  expect(added).toMatchObject({ ok: true, line: 2 });
  if (!added.ok) return;
  expect(added.text.startsWith('Broken line\n  Lint = pnpm lint\n')).toBe(true);
  expect(parseChecks(added.text.split('\n')[2] ?? '').commands).toMatchObject([candidate]);
});

it.each([
  ['an equals sign in the name', 'a=b', ['pnpm']],
  ['a line break in the name', 'a\nEvil = rm', ['pnpm']],
  ['a line separator in the name', 'a\u2028b', ['pnpm']],
  ['a direction override in the name', 'a\u202eb', ['pnpm']],
  ['spaces around the name', ' a ', ['pnpm']],
  ['a line break in an argument', 'a', ['pnpm', 'x\nEvil = rm']],
  ['a paragraph separator in an argument', 'a', ['pnpm', 'x\u2029y']],
  ['a control character in an argument', 'a', ['pnpm', 'x\u0007']],
  ['no command', 'a', []],
])('never writes a candidate with %s', (_what, name, argv) => {
  expect(appendCheck('Lint = pnpm lint', { name, argv })).toEqual({ ok: false, reason: 'invalid' });
});

it('finds the same command under another name and stops at the limit', () => {
  const test = { name: 'test', argv: ['pnpm', 'run', 'test'] };
  expect(appendCheck('Lint = pnpm lint\nUnit = pnpm "run" test', test)).toEqual({
    ok: false,
    reason: 'duplicate',
    line: 1,
  });
  const full = Array.from({ length: 10 }, (_, i) => `C${i} = node ${i}.cjs`).join('\n\n');
  expect(appendCheck(full, test)).toEqual({ ok: false, reason: 'limit' });
});

it('adds only new valid commands after the current draft and warns when suggestions hit the limit', () => {
  const draft = Array.from({ length: 9 }, (_, i) => `C${i} = node ${i}.cjs`).join('\n');
  const added = appendChecks(draft, [
    { name: 'other name', argv: ['node', '0.cjs'] },
    { name: 'bad', argv: ['pnpm', 'run', 'test\nNew = other'] },
    { name: 'test', argv: ['pnpm', 'run', 'test'] },
    { name: 'build', argv: ['pnpm', 'run', 'build'] },
  ]);
  expect(added).toMatchObject({
    ok: true,
    text: draft + '\ntest = pnpm run test',
    line: 9,
    limited: true,
    added: [{ name: 'test', argv: ['pnpm', 'run', 'test'] }],
  });
});

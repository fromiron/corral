import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../..');
const gitFiles = (...paths: string[]) =>
  execFileSync(
    'git',
    [
      'ls-files',
      '-z',
      '--cached',
      ...(paths.length ? ['--others', '--exclude-standard'] : []),
      '--',
      ...paths,
    ],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
    .split('\0')
    .filter(Boolean);

it('uses worktree names in prose, package descriptions and smoke locators', () => {
  const found: string[] = [];
  for (const path of gitFiles(
    'docs/specs',
    'docs/guides',
    'apps/desktop/aur',
    'apps/desktop/scripts',
  )) {
    const lines = readFileSync(join(root, path), 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (path.endsWith('/glossary.md') && line.startsWith('|')) return;
      const prose = path.startsWith('docs/')
        ? line.replace(/`[^`]*`|\]\([^)]+\)|https?:\/\/\S+/g, '')
        : line;
      if (/(?<![\w./-])paddocks?(?![\w/-])|패독/i.test(prose)) found.push(`${path}:${i + 1}`);
    });
  }
  expect(found).toEqual([]);
});

it('keeps native project names throughout the repository', () => {
  const forbidden = /ar[g]os|mi[x]y|\bported\s+from\b/i;
  const found = [
    ...new Set([
      ...gitFiles(),
      ...gitFiles('apps', 'packages', 'docs', 'tests', 'tools', '.github'),
    ]),
  ].filter((path) => {
    if (!lstatSync(join(root, path), { throwIfNoEntry: false })?.isFile())
      return forbidden.test(path);
    const data = readFileSync(join(root, path));
    return forbidden.test(path) || (!data.includes(0) && forbidden.test(data.toString()));
  });
  expect(found).toEqual([]);
});

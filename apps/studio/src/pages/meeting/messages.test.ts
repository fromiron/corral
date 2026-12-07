import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import en from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import ko from '../../../../../packages/react/src/messages/ko.json' with { type: 'json' };

const here = import.meta.dirname;
const sources = [here, join(here, 'board')].flatMap((dir) =>
  readdirSync(dir)
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\./.test(name))
    .map((name) => join(dir, name)),
);

/** Every key a file reads with a literal name, as `Namespace.key`. */
function literalKeys(source: string): string[] {
  const namespaces = new Map(
    [...source.matchAll(/const (\w+) = useTranslations\('([\w.]+)'\)/g)].map((found) => [
      found[1] as string,
      found[2] as string,
    ]),
  );
  return [...source.matchAll(/(?<![\w.])(\w+)\(\s*'([\w.]+)'/g)].flatMap((found) => {
    const namespace = namespaces.get(found[1] as string);
    return namespace ? [`${namespace}.${found[2]}`] : [];
  });
}

const message = (catalog: unknown, path: string) =>
  path
    .split('.')
    .reduce<unknown>(
      (at, key) =>
        at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined,
      catalog,
    );

it('reads only messages that exist in both languages, so no raw key reaches the screen', () => {
  const keys = [...new Set(sources.flatMap((path) => literalKeys(readFileSync(path, 'utf8'))))];
  expect(keys).toContain('MeetingBoard.pinFromAnswer');
  expect(keys.length).toBeGreaterThan(80);
  const missing = keys.flatMap((key) =>
    [
      ['en', en],
      ['ko', ko],
    ].flatMap(([locale, catalog]) =>
      typeof message(catalog, key) === 'string' ? [] : [`${locale}: ${key}`],
    ),
  );
  expect(missing).toEqual([]);
});

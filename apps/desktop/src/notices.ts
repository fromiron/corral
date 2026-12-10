import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function readBundledNotices(directory: string) {
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  if (!names.length) throw new Error('Bundled notices unavailable');
  return Promise.all(
    names.map(async (name) => ({ name, text: await readFile(join(directory, name), 'utf8') })),
  );
}

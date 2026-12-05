import { randomUUID } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { RegressionEval } from '@corral/contracts';
import { decodeText, readBytes, scopedPath } from '../repo-config/paths.ts';
import { conflict, FeatureError } from '../repo-config/routes.ts';
export function saveEval(root: string, raw: RegressionEval) {
  const data = RegressionEval.parse(raw);
  const file = scopedPath(root, `.corral/evals/${data.id}.json`);
  mkdirSync(dirname(file), { recursive: true });
  const temporary = join(dirname(file), `.${randomUUID()}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  try {
    linkSync(temporary, file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST')
      throw conflict('An eval with this ID already exists');
    throw e;
  } finally {
    unlinkSync(temporary);
  }
  return data;
}
export function listEvals(root: string): RegressionEval[] {
  const dir = scopedPath(root, '.corral/evals');
  if (!lstatSync(dir, { throwIfNoEntry: false })) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      try {
        const path = scopedPath(root, `.corral/evals/${name}`);
        const data = RegressionEval.parse(JSON.parse(decodeText(readBytes(path))));
        if (name !== `${data.id}.json`) throw new Error();
        return data;
      } catch {
        throw new FeatureError(400, 'SCHEMA_INVALID', 'Invalid regression eval file');
      }
    });
}

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { staticToolDescriptors } from '@corral/adapter-pi';
import { canonicalJson, type PackageInspection } from '@corral/contracts';
import { type Db, openDatabase } from '@corral/storage-sqlite';
import { FakeClock } from '@corral/testkit';
import { afterEach, expect, it } from 'vitest';
import { SdkResources } from '../../../packages/adapter-pi/src/protocol.ts';
import { HarnessService } from '../src/harness/service.ts';

// docs/specs/harness-contract.md, "그 밖에 쓸 수 있는 스킬": the library never overflows a snapshot.
const CAP = 256;
const roots: string[] = [];
const databases: Db[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function inspect(directory: string): Promise<PackageInspection> {
  const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  return {
    name: manifest.name,
    version: '1.0.0',
    license: null,
    packagePath: null,
    extensions: [],
    skills: readdirSync(join(directory, 'skills'))
      .sort()
      .map((name) => ({ name, description: `Use ${name}.`, entry: `skills/${name}/SKILL.md` })),
  };
}

async function library(packages: number, skillsEach: number) {
  const root = mkdtempSync(join(tmpdir(), 'corral-library-cap-'));
  roots.push(root);
  const db = openDatabase(':memory:');
  databases.push(db);
  const service = new HarnessService({
    root: join(root, 'data'),
    db,
    clock: new FakeClock(),
    inspect,
  });
  const hashes: string[] = [];
  for (let p = 0; p < packages; p++) {
    const source = join(root, `p${p}`);
    for (let k = 0; k < skillsEach; k++) {
      const name = `p${p}-s${String(k).padStart(2, '0')}`;
      mkdirSync(join(source, 'skills', name), { recursive: true });
      writeFileSync(join(source, 'skills', name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
    }
    writeFileSync(join(source, 'package.json'), JSON.stringify({ name: `pack-${p}` }));
    hashes.push(service.install((await service.discoverLocal(source)).reviewId).hash);
  }
  return { service, hashes };
}

it('fills only the room a snapshot has, newest packages first, and says it cut', async () => {
  const { service, hashes } = await library(5, 60);
  const picked = { resourceHash: hashes[0]!, entry: 'skills/p0-s00/SKILL.md' };
  const snapshot = service.preview({ purpose: 'main' as const, skills: [picked] }, 'default')
    .snapshot!;
  expect(snapshot.resources).toHaveLength(CAP);
  expect(snapshot.resources).toContainEqual(
    expect.objectContaining({
      hash: picked.resourceHash,
      entry: picked.entry,
      selectedByRole: true,
    }),
  );
  const count = (hash: string) => snapshot.resources.filter((r) => r.hash === hash).length;
  expect(count(hashes[4]!)).toBe(60);
  expect(count(hashes[1]!)).toBe(60);
  expect(count(hashes[0]!)).toBeLessThan(60);
  expect(snapshot.diagnostics).toContain('library_skills_truncated');
  const runtime = await service.runtimeResources({ harness: snapshot, inputs: [] });
  expect(SdkResources.safeParse(runtime).success).toBe(true);
}, 60_000);

it('a library just under the cap is bound whole with no diagnostic', async () => {
  const { service, hashes } = await library(4, 60);
  const picked = { resourceHash: hashes[0]!, entry: 'skills/p0-s00/SKILL.md' };
  const snapshot = service.preview({ purpose: 'main' as const, skills: [picked] }, 'default')
    .snapshot!;
  expect(snapshot.resources).toHaveLength(240);
  expect(snapshot.diagnostics).not.toContain('library_skills_truncated');
}, 60_000);

// A fixed library resolves to one recorded snapshot: its marks, its order and its hash. Record it
// again only for a deliberate change to the snapshot's form, never to make a failure pass.
it('a fixed library resolves to one recorded snapshot', async () => {
  const { service, hashes } = await library(2, 2);
  const picked = { resourceHash: hashes[0]!, entry: 'skills/p0-s00/SKILL.md' };
  const snapshot = service.preview({ purpose: 'main' as const, skills: [picked] }, 'default')
    .snapshot!;
  const binding = { profileId: 'selected-skills', revision: 1 };
  const packages = [
    'caa2a49bac3256273d4356320cb958e4561496a1686f38eadfe59c6db347260e',
    'b0dcd6936172261bb073ed2a5e4c763c78b4a1ca6f144ba6d70cc20248da4a3d',
  ];
  expect(hashes).toEqual(packages);
  const skill = (pack: number, index: number, marks: object) => ({
    hash: packages[pack],
    name: `pack-${pack}`,
    version: '1.0.0',
    kind: 'skill',
    required: false,
    entry: `skills/p${pack}-s0${index}/SKILL.md`,
    skillMode: 'auto',
    skillName: `p${pack}-s0${index}`,
    ...marks,
  });
  const allowedTools = [
    'search',
    'read_document',
    'generate_image',
    'preview_file',
    'preview_app',
    'preview_action',
    'list_files',
    'read_file',
    'write_file',
    'delete_file',
    'move_file',
    'run_command',
    'read_hashline',
    'edit_hashline',
    'ask_user',
    'update_plan',
    'spawn_subagents',
    'await_tasks',
    'ask',
    'reply',
    'read_artifact',
    'ask_advisor',
    'read',
    'code_graph',
    'read_batch',
    'recall',
    'ci_logs',
  ];
  const digest = (data: unknown) => createHash('sha256').update(canonicalJson(data)).digest('hex');
  const tools = staticToolDescriptors(allowedTools);
  expect(digest(tools)).toBe('c21caca5e1fb36abcbf383f77ff644854639be10637f3e70ada84f7a62014fb3');
  const expected = {
    binding,
    policy: 'strict',
    policyRevision: 1,
    piVersion: '1.3.0',
    startupCommandPolicy: 'none',
    resources: [
      skill(0, 0, { selectedByRole: true }),
      skill(0, 1, { library: true }),
      skill(1, 0, { library: true }),
      skill(1, 1, { library: true }),
    ],
    allowedTools,
    tools,
    diagnostics: [],
    layers: [{ scope: 'role', binding }],
  };
  expect(snapshot).toStrictEqual({ ...expected, snapshotHash: digest(expected) });
});

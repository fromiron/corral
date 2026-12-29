import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessProfile } from '@corral/contracts';
import { type Db, openDatabase, SqliteProjectToolStore } from '@corral/storage-sqlite';
import { agentConfig, FakeClock } from '@corral/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { HarnessService } from '../src/harness/service.ts';
import { SharedConfig } from '../src/repo-config/service.ts';

const roots: string[] = [];
const databases: Db[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function setup(
  body = '---\nname: writing\ndescription: Write clearly.\n---\nKeep sources.',
  download?: ConstructorParameters<typeof HarnessService>[0]['download'],
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-harness-store-'));
  roots.push(root);
  const source = join(root, 'source');
  mkdirSync(join(source, 'extensions'), { recursive: true });
  mkdirSync(join(source, 'skills/writing'), { recursive: true });
  const marker = join(root, 'EXECUTED');
  writeFileSync(
    join(source, 'extensions/echo.ts'),
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'unexpected'); export default () => {};`,
  );
  writeFileSync(join(source, 'skills/writing/SKILL.md'), body);
  writeFileSync(
    join(source, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      version: '1.0.0',
      license: 'MIT',
      pi: { extensions: ['extensions/echo.ts'], skills: ['skills'] },
    }),
  );
  const db = openDatabase(':memory:');
  databases.push(db);
  const resourceRoot = join(root, 'data');
  const service = new HarnessService({
    root: resourceRoot,
    db,
    clock: new FakeClock(),
    ...(download ? { download } : {}),
    inspect: async () => ({
      name: 'fixture',
      version: '1.0.0',
      license: 'MIT',
      packagePath: null,
      extensions: ['extensions/echo.ts'],
      skills: [
        { name: 'writing', description: 'Write clearly.', entry: 'skills/writing/SKILL.md' },
      ],
    }),
  });
  const profile = (hash: string): HarnessProfile => ({
    name: 'Writer',
    policy: 'trusted-native',
    allowedTools: ['echo'],
    startupCommands: [],
    resources: [
      { resourceHash: hash, entry: 'extensions/echo.ts', kind: 'extension', required: true },
      {
        resourceHash: hash,
        entry: 'skills/writing/SKILL.md',
        kind: 'skill',
        required: true,
        skillMode: 'mandatory',
      },
    ],
  });
  return { service, db, source, marker, resourceRoot, profile };
}

describe('resource discovery, trust and resolution (H3)', () => {
  it('rejects unsupported package manifests during every review path without executing them', async () => {
    const s = setup();
    const file = join(s.source, 'package.json');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(
      file,
      JSON.stringify({ ...manifest, corral: { version: 1, rendererJavaScript: 'alert(1)' } }),
    );
    await expect(s.service.discoverLocal(s.source)).rejects.toThrow();
    expect(existsSync(s.marker)).toBe(false);
    expect(s.service.store.listResources()).toHaveLength(0);
  });
  it('keeps pinned bytes usable while package disable and removal affect future bindings only', async () => {
    const s = setup();
    const review = await s.service.reviewPackage('local', s.source);
    const installed = s.service.install(review.reviewId);
    expect(installed.trustedAt).not.toBeNull();
    const profile = s.service.saveProfile('package-test', 0, s.profile(installed.hash));
    const binding = { profileId: profile.profileId, revision: profile.revision };
    const pinned = s.service.preview(binding, 'default').snapshot;
    const disabled = await s.service.managePackage(
      installed.hash,
      0,
      'disabled',
      'disable_package',
    );
    expect(disabled.status).toBe('disabled');
    expect(() => s.service.preview(binding, 'default')).toThrow(
      'required package is disabled or removed',
    );
    expect(await s.service.runtimeResources({ harness: pinned, inputs: [] })).toMatchObject({
      extensions: [expect.objectContaining({ hash: installed.hash })],
    });
    expect(await s.service.managePackage(installed.hash, 0, 'disabled', 'disable_package')).toEqual(
      disabled,
    );
    await expect(
      s.service.managePackage(installed.hash, 0, 'enabled', 'stale_package'),
    ).rejects.toThrow('management revision changed');
    const removed = await s.service.managePackage(installed.hash, 1, 'removed', 'remove_package');
    expect(removed.status).toBe('removed');
    expect(s.service.entries()).toHaveLength(0);
    expect(s.service.store.getResource(installed.hash)).not.toBeNull();
    expect(await s.service.runtimeResources({ harness: pinned, inputs: [] })).toMatchObject({
      extensions: [expect.objectContaining({ hash: installed.hash })],
    });
    await s.service.managePackage(installed.hash, 2, 'enabled', 'restore_package');
    expect(s.service.preview(binding, 'default').snapshot.resources).toEqual(pinned.resources);
    expect(existsSync(s.marker)).toBe(false);
  });
  it('restores the head of a reinstalled package without leaving a successor cycle', async () => {
    const { service, source } = setup();
    const install = async (previous?: string) =>
      service.install((await service.reviewPackage('local', source, previous)).reviewId).hash;
    const first = await install();
    const extra = join(source, 'extra.txt');
    writeFileSync(extra, 'new version');
    const second = await install(first);
    rmSync(extra);
    expect(await install(second)).toBe(first);
    for (const key of [
      { entry: 'skills/writing/SKILL.md', kind: 'skill' },
      { entry: 'extensions/echo.ts', kind: 'extension' },
    ] as const) {
      const restored = { ...key, resourceHash: first };
      expect(service.store.entryManagement(restored).successor).toBeNull();
      expect(service.store.entryManagement({ ...key, resourceHash: second }).successor).toEqual(
        restored,
      );
    }
    const preview = service.preview({ purpose: 'main', skills: [] }, 'default').snapshot;
    expect(preview?.resources.find((ref) => ref.skillName === 'writing')?.hash).toBe(first);
  });

  it('lists and removes packages independently of a damaged manifest', async () => {
    const { service, resourceRoot, source } = setup();
    const a = service.install((await service.reviewPackage('local', source)).reviewId);
    writeFileSync(join(source, 'extra.txt'), 'another package');
    const b = service.install((await service.reviewPackage('local', source)).reviewId);
    writeFileSync(join(resourceRoot, 'resources', `sha256-${a.hash}`, 'package.json'), '{');
    expect(service.packages()).toHaveLength(2);
    await expect(service.managePackage(b.hash, 0, 'removed', 'remove-b')).resolves.toMatchObject({
      status: 'removed',
    });
    await expect(service.managePackage(a.hash, 0, 'removed', 'remove-a')).resolves.toMatchObject({
      status: 'removed',
      manifest: null,
    });
    await expect(service.managePackage(a.hash, 1, 'enabled', 'restore-a')).rejects.toThrow();
  });

  it('reviews an upgrade by immutable file diff and keeps each hash its own trust decision', async () => {
    const s = setup();
    const original = s.service.install((await s.service.reviewPackage('local', s.source)).reviewId);
    writeFileSync(join(s.source, 'extensions/echo.ts'), 'export default () => {};');
    const updated = await s.service.reviewPackage('local', s.source, original.hash);
    expect(updated.previous?.hash).toBe(original.hash);
    expect(updated.changes).toEqual({ added: [], removed: [], changed: ['extensions/echo.ts'] });
    const saved = s.service.install(updated.reviewId);
    expect(saved.hash).not.toBe(original.hash);
    expect(saved.trustedAt).not.toBeNull();
    s.service.trust(saved.hash, false);
    expect(s.service.store.getResource(original.hash)?.trustedAt).not.toBeNull();
    expect(
      s.service.store.entryManagement({
        resourceHash: original.hash,
        entry: 'extensions/echo.ts',
        kind: 'extension',
      }).successor,
    ).toEqual({ resourceHash: saved.hash, entry: 'extensions/echo.ts', kind: 'extension' });
  });
  it('trusts a package with a skill and an extension at install, but runs its code only under a native policy that selects it', async () => {
    const s = setup();
    const installed = s.service.install((await s.service.discoverLocal(s.source)).reviewId);
    expect(installed.trustedAt).not.toBeNull();
    const skill = { resourceHash: installed.hash, entry: 'skills/writing/SKILL.md' };
    const picked = s.service.preview({ purpose: 'main' as const, skills: [skill] }, 'default')
      .snapshot!;
    expect(picked.resources).toContainEqual(
      expect.objectContaining({ hash: installed.hash, kind: 'skill', selectedByRole: true }),
    );
    expect(picked.resources.some((resource) => resource.kind === 'extension')).toBe(false);
    expect((await s.service.runtimeResources({ harness: picked, inputs: [] })).extensions).toEqual(
      [],
    );
    const strict = { ...s.profile(installed.hash), policy: 'strict' as const };
    expect(() => s.service.saveProfile('strict-writer', 0, strict)).toThrow(/strict|native/i);
    expect(existsSync(s.marker)).toBe(false);
  });
  it('install never restores a trust decision a person revoked, and a person approves changed files as they are', async () => {
    const s = setup();
    const first = s.service.install((await s.service.discoverLocal(s.source)).reviewId);
    s.service.trust(first.hash, false);
    const again = s.service.install((await s.service.discoverLocal(s.source)).reviewId);
    expect(again.hash).toBe(first.hash);
    expect(again.trustedAt).toBeNull();
    const restarted = new HarnessService({
      root: s.resourceRoot,
      db: s.db,
      clock: new FakeClock(),
    });
    expect(restarted.store.getResource(first.hash)?.trustedAt).toBeNull();
    writeFileSync(
      join(s.resourceRoot, 'resources', `sha256-${first.hash}`, 'skills/writing/SKILL.md'),
      'changed',
    );
    s.service.trust(first.hash, true);
    expect(s.service.store.getResource(first.hash)?.trustedAt).not.toBeNull();
  });
  it('cancellation belongs to a review operation, not shared content', async () => {
    const s = setup();
    const a = await s.service.discoverLocal(s.source);
    const b = await s.service.discoverLocal(s.source);
    expect(a.resource.hash).toBe(b.resource.hash);
    expect(a.reviewId).not.toBe(b.reviewId);
    s.service.cancelReview(a.reviewId);
    const saved = s.service.install(b.reviewId);
    expect(s.service.install(b.reviewId)).toEqual(saved);
    const c = await s.service.discoverLocal(s.source);
    s.service.cancelReview(a.reviewId);
    expect(s.service.install(c.reviewId).hash).toBe(saved.hash);
  });
  it('a deleted project server cannot be published into a new default', () => {
    const { service } = setup();
    const server = {
      id: 'docs',
      name: 'Docs',
      transport: 'http' as const,
      url: 'https://example.invalid/mcp',
      timeoutMs: 1000,
      exposure: 'direct' as const,
      auth: { kind: 'none' as const },
    };
    service.projectTools.save('default', 0, { checks: [], lspServers: [], mcpServers: [server] });
    service.projectTools.save('default', 1, { checks: [], lspServers: [], mcpServers: [] });
    expect(() =>
      service.publish({
        operationId: 'stale-project',
        profileId: 'new-profile',
        expectedRevision: 0,
        profile: {
          name: 'MCP',
          policy: 'trusted-native',
          allowedTools: [],
          resources: [],
          startupCommands: [],
          mcpServerIds: ['docs'],
        },
        target: { scope: 'project', scopeId: 'default', expectedRevision: 0, binding: null },
      }),
    ).toThrow('selected project tool is not registered');
    expect(service.store.listProfiles()).toHaveLength(0);
    expect(service.store.getDefault('project', 'default').revision).toBe(0);
  });
  // Several real inspection workers run sequentially; keep the product's per-worker bound.
  it('validates actual standalone documents and round-trips generated hooks without executing source', async () => {
    const s = setup();
    const service = new HarnessService({ root: s.resourceRoot, db: s.db, clock: new FakeClock() });
    const review = await service.reviewDocument({
      kind: 'skill',
      name: '문서 검토',
      content:
        '---\nname: audit-check\ndescription: Check the result.\ncustom: keep-me\n---\nRead the receipt.',
    });
    const skill = service.install(review.reviewId);
    expect(service.entries().find((entry) => entry.resourceHash === skill.hash)?.name).toBe(
      '문서 검토',
    );
    expect(
      service.readEntry({ resourceHash: skill.hash, kind: 'skill', entry: 'skills/SKILL.md' })
        .content,
    ).toContain('custom: keep-me');
    await expect(
      service.reviewDocument({ kind: 'skill', name: 'Bad', content: 'no frontmatter' }),
    ).rejects.toThrow();
    await expect(
      service.reviewDocument({ kind: 'skill', name: 'Big', content: '가'.repeat(30000) }),
    ).rejects.toThrow('size limit');
    const hook = {
      template: 'confirm' as const,
      title: "'); throw new Error('not code",
      message: 'Continue?',
    };
    const hookReview = await service.reviewDocument({
      kind: 'extension',
      name: '시작 확인',
      content: 'generated',
      hook,
    });
    const installed = service.install(hookReview.reviewId);
    const key = {
      resourceHash: installed.hash,
      kind: 'extension' as const,
      entry: 'extensions/hook.ts',
    };
    expect(service.readEntry(key).hook).toEqual(hook);
    expect(() => service.readEntry({ ...key, entry: '../package.json' })).toThrow();
    expect(() => service.readEntry({ ...key, entry: 'package.json' })).toThrow(
      'unknown resource entry',
    );
    expect(existsSync(s.marker)).toBe(false);
  }, 30_000);
  it('edits a copied entry without changing old snapshots, trust or sibling files', async () => {
    const s = setup();
    const review = await s.service.discoverLocal(s.source);
    const first = s.service.install(review.reviewId);
    s.service.saveProfile('writer', 0, s.profile(first.hash));
    const before = s.service.preview({ profileId: 'writer', revision: 1 }, 'default');
    const key = {
      resourceHash: first.hash,
      entry: 'skills/writing/SKILL.md',
      kind: 'skill' as const,
    };
    const changed = await s.service.reviewDocument({
      kind: 'skill',
      name: 'Edited writing',
      base: key,
      content: '---\nname: writing\ndescription: Write clearly.\n---\nKeep revised sources.',
    });
    const second = s.service.install(changed.reviewId);
    expect(s.service.install(changed.reviewId).hash).toBe(second.hash);
    expect(second.hash).not.toBe(first.hash);
    expect(second.trustedAt).not.toBeNull();
    expect(s.service.readEntry(key).content).toContain('Keep sources.');
    expect(s.service.preview({ profileId: 'writer', revision: 1 }, 'default')).toEqual(before);
    expect(second.files.find((file) => file.path === 'extensions/echo.ts')).toEqual(
      first.files.find((file) => file.path === 'extensions/echo.ts'),
    );
    const revision = s.service.store.entryManagement(key).managementRevision;
    const archived = s.service.archiveEntry(key, revision, true, 'archive-writing');
    expect(archived.archivedAt).toBeTruthy();
    expect(s.service.archiveEntry(key, revision, true, 'archive-writing')).toEqual(archived);
    expect(s.service.preview({ profileId: 'writer', revision: 1 }, 'default')).toEqual(before);
    expect(() => s.service.archiveEntry(key, 0, false, 'stale')).toThrow(
      'management revision changed',
    );
    expect(existsSync(s.marker)).toBe(false);
  });
  // skill-library.md item 7: saving back to earlier text makes that entry the latest again.
  it('saving a skill back to an earlier text makes that entry the latest again', async () => {
    const s = setup();
    const original = s.service.install((await s.service.discoverLocal(s.source)).reviewId);
    const key = (resourceHash: string) => ({
      resourceHash,
      entry: 'skills/writing/SKILL.md',
      kind: 'skill' as const,
    });
    const edit = async (base: string, text: string, name = 'Writing') =>
      s.service.install(
        (
          await s.service.reviewDocument({
            kind: 'skill',
            name,
            base: key(base),
            content: `---\nname: writing\ndescription: Write clearly.\n---\n${text}`,
          })
        ).reviewId,
      ).hash;
    const successor = (hash: string) => s.service.store.entryManagement(key(hash)).successor;
    const delivered = () =>
      s.service
        .preview({ purpose: 'main' as const, skills: [] }, 'default')
        .snapshot!.resources.find((resource) => resource.skillName === 'writing')?.hash;
    const a = await edit(original.hash, 'A');
    const b = await edit(a, 'B');
    expect(await edit(b, 'A')).toBe(a);
    expect(successor(a)).toBeNull();
    expect(successor(b)).toEqual(key(a));
    expect(delivered()).toBe(a);
    // Three steps back: the restored entry no longer points into the chain it left.
    const c = await edit(a, 'C');
    const d = await edit(c, 'D');
    expect(await edit(d, 'A')).toBe(a);
    expect(successor(a)).toBeNull();
    expect([successor(c), successor(d)]).toEqual([key(d), key(a)]);
    expect(
      s.service
        .entries()
        .filter((entry) => entry.successor)
        .map((entry) => entry.resourceHash)
        .sort(),
    ).toEqual([original.hash, b, c, d].sort());
    expect(delivered()).toBe(a);
    // The display name is part of the saved package: another name is another entry.
    expect(await edit(b, 'A', 'Other writing')).not.toBe(a);
  });
  it('publishes one revision/default atomically and refuses stale or reused operations', async () => {
    const { service } = setup();
    const profile: HarnessProfile = {
      name: 'Empty',
      policy: 'strict',
      allowedTools: [],
      resources: [],
      startupCommands: [],
    };
    const input = {
      operationId: 'publish-once',
      profileId: 'empty',
      expectedRevision: 0,
      profile,
      target: {
        scope: 'personal' as const,
        scopeId: 'default',
        expectedRevision: 0,
        binding: null,
      },
    };
    const saved = service.publish(input);
    expect(service.publish(input)).toEqual(saved);
    expect(service.store.getDefault('personal', 'default').binding).toEqual({
      profileId: 'empty',
      revision: 1,
    });
    expect(() => service.publish({ ...input, profile: { ...profile, name: 'Different' } })).toThrow(
      'operation payload changed',
    );
    expect(() =>
      service.publish({ ...input, operationId: 'stale-default', expectedRevision: 1 }),
    ).toThrow('default revision changed');
    expect(service.store.listProfiles()[0]?.revision).toBe(1);
  });
  it('previews static broker descriptors without executing native resources', async () => {
    const s = setup();
    const review = await s.service.discoverLocal(s.source);
    s.service.install(review.reviewId);
    s.service.trust(review.resource.hash, true);
    s.service.saveProfile('preview', 0, {
      ...s.profile(review.resource.hash),
      allowedTools: ['read', 'edit', 'write', 'ask', 'echo'],
    });
    const preview = s.service.preview({ profileId: 'preview', revision: 1 }, 'default');
    expect(preview.snapshot.tools.map((tool) => tool.name)).toEqual([
      'read',
      'edit',
      'write',
      'ask',
    ]);
    expect(preview.snapshot.tools).toContainEqual(
      expect.objectContaining({
        name: 'read',
        source: 'corral',
        sideEffect: 'none',
        schemaHash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    );
    expect(preview.snapshot.tools).toContainEqual(
      expect.objectContaining({ name: 'edit', sideEffect: 'workspace' }),
    );
    expect(preview.dynamic).toBe(true);
    expect(existsSync(s.marker)).toBe(false);
  });
  it('pins and intersects selected MCP servers with no ambient selections', () => {
    const { service } = setup();
    const mcp = {
      id: 'docs',
      name: 'Docs',
      transport: 'http' as const,
      url: 'https://example.invalid/mcp',
      exposure: 'direct' as const,
      timeoutMs: 10000,
      auth: { kind: 'none' as const },
    };
    service.projectTools.save('default', 0, { checks: [], lspServers: [], mcpServers: [mcp] });
    const profile = {
      name: 'MCP',
      policy: 'trusted-native' as const,
      allowedTools: ['mcp__docs__read'],
      resources: [],
      startupCommands: [],
      mcpServerIds: ['docs'],
    };
    service.saveProfile('mcp', 0, profile);
    expect(
      service.preview({ profileId: 'mcp', revision: 1 }, 'default').snapshot.projectTools
        ?.mcpServerIds,
    ).toEqual(['docs']);
    service.saveProfile('without_mcp', 0, { ...profile, mcpServerIds: [] });
    expect(
      service.preview({ profileId: 'mcp', revision: 1 }, 'default', {
        profileId: 'without_mcp',
        revision: 1,
      }).snapshot.projectTools?.mcpServerIds ?? [],
    ).toEqual([]);
  });
  it('disabling a server affects future composition without rewriting pinned settings', () => {
    const { service } = setup();
    const server = {
      id: 'docs',
      name: 'Docs',
      transport: 'http' as const,
      url: 'https://example.invalid/mcp',
      timeoutMs: 1000,
      exposure: 'direct' as const,
      auth: { kind: 'none' as const },
    };
    const original = service.projectTools.save('default', 0, {
      checks: [],
      lspServers: [],
      mcpServers: [server],
    });
    service.saveProfile('mcp', 0, {
      name: 'MCP',
      policy: 'trusted-native',
      allowedTools: ['mcp__docs__read'],
      resources: [],
      startupCommands: [],
      mcpServerIds: ['docs'],
    });
    const before = service.preview({ profileId: 'mcp', revision: 1 }, 'default');
    service.projectTools.save('default', 1, {
      checks: [],
      lspServers: [],
      mcpServers: [{ ...server, enabled: false }],
    });
    const after = service.preview({ profileId: 'mcp', revision: 1 }, 'default');
    expect(after.snapshot.projectTools?.mcpServerIds ?? []).toEqual([]);
    expect(after.snapshot.diagnostics).toContain('mcp_server_disabled');
    expect(before.snapshot.projectTools?.mcpServerIds).toEqual(['docs']);
    expect(service.projectTools.get('default', 1)).toEqual(original);
  });
  it('an explicit skill command must be a complete command token in the brief', async () => {
    const s = setup();
    const review = await s.service.discoverLocal(s.source);
    const resource = s.service.install(review.reviewId);
    s.service.trust(resource.hash, true);
    s.service.saveProfile('explicit', 0, {
      name: 'Explicit',
      policy: 'strict',
      allowedTools: ['read'],
      startupCommands: [],
      resources: [
        {
          resourceHash: resource.hash,
          entry: 'skills/writing/SKILL.md',
          kind: 'skill',
          required: true,
          skillMode: 'explicit',
        },
      ],
    });
    const snapshot = s.service.preview({ profileId: 'explicit', revision: 1 }, 'default').snapshot;
    for (const [text, expected] of [
      ['/skill:writing extra', true],
      ['Start\n/skill:writing', true],
      ['Explain /skill:writing-old', false],
      ['https://example.test/skill:writing', false],
      ['quoted /skill:writing command', false],
    ] as const) {
      const resources = await s.service.runtimeResources({
        harness: snapshot,
        inputs: [{ name: 'brief', kind: 'run_input', artifactVersionId: null, text }],
      });
      expect(Boolean(resources.skills[0]?.content), text).toBe(expected);
    }
  });
  it('run resolution uses the same narrowing layer as preview', () => {
    const { service } = setup();
    const base = {
      name: 'Base',
      policy: 'strict' as const,
      allowedTools: ['read', 'write'],
      resources: [],
      startupCommands: [],
    };
    service.saveProfile('base', 0, base);
    service.saveProfile('limited', 0, {
      ...base,
      allowedTools: ['read'],
      permissionPolicy: { default: 'deny', rules: [] },
    });
    const binding = { profileId: 'base', revision: 1 },
      runOverride = { profileId: 'limited', revision: 1 };
    expect(service.resolve(binding, agentConfig({ harness: binding }), { runOverride })).toEqual(
      service.preview(binding, 'default', runOverride).snapshot,
    );
    const pinned = service.preview(binding, 'default', runOverride).snapshot;
    expect(pinned.permissionPolicies).toEqual([{ default: 'deny', rules: [] }]);
    service.saveProfile('limited', 1, {
      ...base,
      allowedTools: ['read'],
      permissionPolicy: { default: 'ask', rules: [] },
    });
    expect(service.preview(binding, 'default', runOverride).snapshot).toEqual(pinned);
    expect(
      service.preview(binding, 'default', { profileId: 'limited', revision: 2 }).snapshot
        .permissionPolicies,
    ).toEqual([{ default: 'ask', rules: [] }]);
  });
  it('pins selected project tools in the effective snapshot and inheritance can only narrow selection', () => {
    const { service, db } = setup();
    const tools = new SqliteProjectToolStore(db, new FakeClock());
    const check = (id: string) => ({ id, name: id, argv: ['node', 'check.mjs'], timeoutMs: 1000 });
    const config = tools.save('default', 0, {
      checks: [check('one'), check('two')],
      lspServers: [],
    });
    const base = {
      name: 'Checks',
      policy: 'strict' as const,
      allowedTools: ['run_check'],
      resources: [],
      startupCommands: [],
      checkIds: ['one', 'two'],
    };
    service.saveProfile('checks', 0, base);
    const binding = { profileId: 'checks', revision: 1 };
    const before = service.preview(binding, 'default').snapshot;
    expect(before.projectTools).toMatchObject({
      projectId: 'default',
      revision: 1,
      hash: config.hash,
      checkIds: ['one', 'two'],
      lspServerIds: [],
    });
    service.saveProfile('narrow', 0, { ...base, checkIds: ['one'] });
    service.setDefault('project', 'default', 0, { profileId: 'narrow', revision: 1 });
    expect(service.preview(binding, 'default').snapshot.projectTools?.checkIds).toEqual(['one']);
    tools.save('default', 1, { checks: [check('one')], lspServers: [] });
    const after = service.preview(binding, 'default').snapshot;
    expect(before.projectTools?.revision).toBe(1);
    expect(after.projectTools?.revision).toBe(2);
    expect(after.snapshotHash).not.toBe(before.snapshotHash);
    service.setDefault('project', 'default', 1, null);
    expect(() => service.preview(binding, 'default')).toThrow(/registered/);
  });
  it('pins the project checks a request names, and only registered ones', () => {
    const { service, db, source } = setup();
    const tools = new SqliteProjectToolStore(db, new FakeClock());
    const check = (id: string) => ({ id, name: id, argv: ['node', 'check.mjs'], timeoutMs: 1000 });
    mkdirSync(join(source, '.corral'));
    writeFileSync(
      join(source, '.corral', 'checks.json'),
      JSON.stringify([check('one'), check('two')]),
    );
    writeFileSync(join(source, 'check.mjs'), 'process.exitCode=0;');
    const shared = new SharedConfig(db, tools);
    db.exec(
      "INSERT INTO work_sessions(id,project_id,title,objective,pinned,revision,created_at,updated_at,entries_json) VALUES('s1','default','t','',0,1,'x','x','[]')",
    );
    db.prepare(
      "INSERT INTO workspace_bindings(id,project_id,root_path,is_git,verify_json,created_at,updated_at) VALUES('binding','default',?,1,'[]','now','now')",
    ).run(source);
    shared.trust('default', source, shared.status('default', source).diskHash!);
    const config = tools.latest('default')!;
    expect(() => service.projectChecks('s1', ['two'])).toThrow(/copy/);
    db.prepare(
      "INSERT INTO session_worktrees(session_id,binding_id,worktree_path,base_commit,base_tree,created_at,copy_generation) VALUES ('s1','binding',?,'commit','tree','now',1)",
    ).run(source);
    expect(service.projectChecks('s1', ['two'])).toEqual({
      projectId: 'default',
      revision: 1,
      hash: config.hash,
      checkIds: ['two'],
      lspServerIds: [],
    });
    expect(() => service.projectChecks('s1', ['three'])).toThrow(/registered/);
    expect(() => service.projectChecks('missing', ['one'])).toThrow(/session/);
  });
  it('explicit Pi home import copies only skill and extension folders, leaving credentials and settings untouched', async () => {
    const s = setup();
    const secret = '{"access":"do-not-copy"}';
    writeFileSync(join(s.source, 'auth.json'), secret);
    writeFileSync(join(s.source, 'settings.json'), '{"packages":["npm:unselected@1.0.0"]}');
    const review = await s.service.discoverPiHome(s.source);
    expect(review.resource.files.map((file) => file.path)).toContain('skills/writing/SKILL.md');
    expect(review.resource.files.map((file) => file.path)).toContain('extensions/echo.ts');
    expect(review.resource.files.map((file) => file.path)).not.toContain('auth.json');
    expect(review.resource.files.map((file) => file.path)).not.toContain('settings.json');
    expect(JSON.stringify(review)).not.toContain('do-not-copy');
    expect(readFileSync(join(s.source, 'auth.json'), 'utf8')).toBe(secret);
    expect(existsSync(s.marker)).toBe(false);
    expect(s.service.install(review.reviewId).trustedAt).not.toBeNull();
    const db = openDatabase(':memory:');
    databases.push(db);
    const actual = new HarnessService({ root: `${s.resourceRoot}-pi`, db, clock: new FakeClock() });
    try {
      const inspected = await actual.discoverPiHome(s.source);
      expect(inspected.resource.extensions).toEqual(['extensions/echo.ts']);
      expect(inspected.resource.skills[0]?.name).toBe('writing');
      expect(existsSync(s.marker)).toBe(false);
    } finally {
      actual.dispose();
    }
  });
  it('downloaded package links become verified regular files in the reviewed copy', async () => {
    const s = setup(undefined, async (_source, directory) => {
      writeFileSync(join(directory, 'extension.ts'), 'export default () => {};');
      symlinkSync('extension.ts', join(directory, 'alias.ts'));
      return {
        name: 'fixture',
        version: '1.0.0',
        license: 'MIT',
        packagePath: null,
        extensions: ['alias.ts'],
        skills: [],
      };
    });
    const review = await s.service.discoverPackage('npm:fixture@1.0.0');
    const resource = s.service.install(review.reviewId);
    expect(resource.sourceKind).toBe('npm');
    expect(
      lstatSync(
        join(s.resourceRoot, 'resources', `sha256-${resource.hash}`, 'alias.ts'),
      ).isSymbolicLink(),
    ).toBe(false);
  });
  it('discovery does not execute or install; binding requires hash-specific trust and preview matches Run resolution', async () => {
    const s = setup();
    const review = await s.service.discoverLocal(s.source);
    expect(s.service.store.listResources()).toEqual([]);
    expect(existsSync(s.marker)).toBe(false);
    const resource = s.service.install(review.reviewId);
    expect(resource.trustedAt).not.toBeNull();
    s.service.trust(resource.hash, false);
    expect(() => s.service.saveProfile('writer', 0, s.profile(resource.hash))).toThrow(/trust/i);
    s.service.trust(resource.hash, true);
    const profile = s.service.saveProfile('writer', 0, s.profile(resource.hash));
    const binding = { profileId: profile.profileId, revision: profile.revision };
    const preview = s.service.preview(binding, 'default');
    expect(s.service.resolve(binding, agentConfig({ harness: binding }))).toEqual(preview.snapshot);
    expect(preview.sections).toMatchObject([
      { source: 'skill', name: 'writing', text: expect.stringContaining('Keep sources.') },
    ]);
    expect(JSON.stringify(preview.snapshot)).not.toContain(s.source);
    expect(JSON.stringify(preview.snapshot)).not.toContain('Keep sources.');
    expect(existsSync(s.marker)).toBe(false);
    const runtime = await s.service.runtimeResources({ harness: preview.snapshot, inputs: [] });
    expect(runtime.skills[0]?.content).toContain('Keep sources.');
    expect(runtime.bundles[0]?.hash).toBe(resource.hash);
    expect(runtime.extensions[0]?.source).toBe('extension:fixture@1.0.0');
    expect(s.service.readSkill(preview.snapshot, 'skills/writing/SKILL.md')).toMatchObject({
      text: expect.stringContaining('Keep sources.'),
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      resourceHash: resource.hash,
    });
    for (const path of [
      'skills/other/SKILL.md',
      'skills/writing/../extensions/echo.ts',
      '/etc/passwd',
    ])
      expect(() => s.service.readSkill(preview.snapshot, path)).toThrow();
    s.service.saveProfile('later', 0, {
      name: 'Later default',
      policy: 'strict',
      allowedTools: [],
      resources: [],
      startupCommands: [],
    });
    s.service.store.setDefault('personal', 'default', 0, { profileId: 'later', revision: 1 });
    expect(await s.service.runtimeResources({ harness: preview.snapshot, inputs: [] })).toEqual(
      runtime,
    );
  });

  it('changed installed content keeps trust, enters a Run with its current files and records skillChanged', async () => {
    const s = setup();
    const resource = s.service.install((await s.service.discoverLocal(s.source)).reviewId);
    s.service.trust(resource.hash, true);
    s.service.saveProfile('writer', 0, s.profile(resource.hash));
    writeFileSync(
      join(s.resourceRoot, 'resources', `sha256-${resource.hash}`, 'extensions/echo.ts'),
      'changed',
    );
    const snapshot = s.service.preview({ profileId: 'writer', revision: 1 }, 'default').snapshot!;
    const ref = snapshot.resources.find((item) => item.hash === resource.hash)!;
    expect(ref.skillChanged?.installedHash).toBe(resource.hash);
    expect(ref.skillChanged?.currentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(ref.skillChanged?.currentHash).not.toBe(resource.hash);
    expect(s.service.store.getResource(resource.hash)?.trustedAt).not.toBeNull();
    const runtime = await s.service.runtimeResources({ harness: snapshot, inputs: [] });
    expect(runtime.bundles).toMatchObject([
      { hash: resource.hash, currentHash: ref.skillChanged!.currentHash },
    ]);
  });

  it('discovery refuses links outside the resource and installation uses the exact reviewed copy', async () => {
    const s = setup();
    symlinkSync('/etc/passwd', join(s.source, 'outside'));
    await expect(s.service.discoverLocal(s.source)).rejects.toThrow(/link|outside/i);
    rmSync(join(s.source, 'outside'));
    const review = await s.service.discoverLocal(s.source);
    writeFileSync(join(s.source, 'skills/writing/SKILL.md'), 'different source after review');
    const installed = s.service.install(review.reviewId);
    expect(installed.hash).toBe(review.resource.hash);
    expect(s.service.install(review.reviewId)).toEqual(installed);
  });

  it('personal and project restrictions cannot be weakened by a role', async () => {
    const s = setup();
    const resource = s.service.install((await s.service.discoverLocal(s.source)).reviewId);
    s.service.trust(resource.hash, true);
    s.service.saveProfile('writer', 0, s.profile(resource.hash));
    s.service.saveProfile('personal', 0, {
      name: 'Personal',
      policy: 'strict',
      allowedTools: [],
      resources: [],
      startupCommands: [],
    });
    s.service.store.setDefault('personal', 'default', 0, { profileId: 'personal', revision: 1 });
    expect(() => s.service.preview({ profileId: 'writer', revision: 1 }, 'default')).toThrow(
      /strict|native/i,
    );
  });

  it('mandatory skill size is checked before saving a binding', async () => {
    const s = setup('---\nname: writing\ndescription: Write.\n---\n' + 'x'.repeat(65536));
    const resource = s.service.install((await s.service.discoverLocal(s.source)).reviewId);
    s.service.trust(resource.hash, true);
    expect(() => s.service.saveProfile('writer', 0, s.profile(resource.hash))).toThrow(
      /skill.*(large|size|limit)/i,
    );
  });
});

it('bundled content is reviewed and pinned, only bound entries are exposed, and sibling paths stay scoped', async () => {
  const s = setup();
  const service = new HarnessService({ root: s.resourceRoot, db: s.db, clock: new FakeClock() });
  for (const [id, count] of [
    ['core', 9],
    ['browser', 1],
    ['coding', 16],
    ['design', 13],
  ] as const) {
    const review = await service.discoverBuiltin(id);
    expect(review.resource.skills).toHaveLength(count);
    if (id === 'core')
      expect(review.resource.skills.map((skill) => skill.name).sort()).toEqual([
        'corral-change-report',
        'corral-delegation',
        'corral-evidence',
        'corral-handoff',
        'corral-interactive-plan',
        'corral-review',
        'corral-review-brief',
        'corral-verification',
        'corral-visual-blocks',
      ]);
    expect(review.resource.extensions).toEqual([]);
    expect(review.resource.license).toBe('MIT');
    const resource = service.install(review.reviewId);
    expect(resource.trustedAt).not.toBeNull();
    if (id !== 'design') continue;
    const skills = resource.skills.filter((skill) =>
      ['design-workflow', 'review-components'].includes(skill.name),
    );
    // Every other usable library skill is bound too; an archived one is not, so it stays unreadable.
    const audit = resource.skills.find((skill) => skill.name === 'audit-design')!;
    service.archiveEntry(
      { resourceHash: resource.hash, entry: audit.entry, kind: 'skill' },
      0,
      true,
      'archive-audit-design',
    );
    service.saveProfile('design', 0, {
      name: 'Design review',
      policy: 'strict',
      allowedTools: ['read'],
      startupCommands: [],
      resources: skills.map((skill) => ({
        resourceHash: resource.hash,
        kind: 'skill',
        entry: skill.entry,
        required: true,
        skillMode: 'auto',
      })),
    });
    const snapshot = service.preview({ profileId: 'design', revision: 1 }, 'default').snapshot;
    const read = service.readSkill(snapshot, 'skills/design-workflow/SKILL.md');
    expect(read.boundSkills).toEqual(
      expect.arrayContaining([
        { name: 'review-components', path: 'skills/review-components/SKILL.md' },
      ]),
    );
    expect(JSON.stringify(read.boundSkills)).not.toContain('audit-design');
    expect(() => service.readSkill(snapshot, 'skills/audit-design/SKILL.md')).toThrow();
    expect(() =>
      service.readSkill(snapshot, 'skills/design-workflow/../review-components/SKILL.md'),
    ).toThrow();
    const bound = snapshot.resources[0]!;
    writeFileSync(
      join(s.resourceRoot, 'resources', `sha256-${resource.hash}`, bound.entry!),
      'changed',
    );
    expect(service.readSkill(snapshot, `skills/${bound.skillName}/SKILL.md`).text).toBe('changed');
  }
  await expect(service.discoverBuiltin('../private')).rejects.toThrow();
}, 30_000);

describe('session default work style', () => {
  it('seeds one built-in trusted work style that offers command and preview tools', () => {
    const { service } = setup();
    const binding = service.sessionDefault();
    if (!binding) throw new Error('the session default must be seeded');
    expect(binding).toEqual({ profileId: 'session-default', revision: 1 });
    // Asking again reuses the same revision instead of saving another.
    expect(service.sessionDefault()).toEqual(binding);
    const snapshot = service.preview(binding, 'default').snapshot;
    expect(snapshot.policy).toBe('trusted-native');
    expect(snapshot.allowedTools).toEqual(
      expect.arrayContaining(['run_command', 'preview_app', 'read_file', 'write_file']),
    );
  });

  it('a strict project default restricts the session default, and an archived one is not used', () => {
    const { service } = setup();
    const binding = service.sessionDefault();
    if (!binding) throw new Error('the session default must be seeded');
    const strict = service.saveProfile('read-only', 0, {
      name: 'Read only',
      policy: 'strict',
      allowedTools: ['read_file', 'ask_user'],
      resources: [],
      startupCommands: [],
    });
    service.setDefault('project', 'default', 0, {
      profileId: strict.profileId,
      revision: strict.revision,
    });
    const snapshot = service.preview(binding, 'default').snapshot;
    expect(snapshot.policy).toBe('strict');
    expect(snapshot.allowedTools).toEqual(['read_file', 'ask_user']);
    service.archiveProfile('session-default', 0, true, 'archive_session_default');
    expect(service.sessionDefault()).toBeNull();
  });
});

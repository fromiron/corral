import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { ProjectAutomationApi } from '@corral/client';
import { openDatabase } from '@corral/storage-sqlite';
import Fastify from 'fastify';
import { expect, test, vi } from 'vitest';
import { ACP_REGISTRY_URL } from '../src/acp-registry/registry-index.ts';
import { AcpRegistryInstaller } from '../src/acp-registry/registry-install.ts';
import { registerExternalAgents } from '../src/acp-registry/routes.ts';
import { AgentRegistry } from '../src/acp-registry/service.ts';

test('only an opt-in list reports which built-in ACP commands are on PATH, without running or registering them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'corral-preset-path-'));
  const db = openDatabase(':memory:');
  const app = Fastify();
  const probe = vi.fn();
  try {
    await writeFile(join(root, 'codex-acp'), 'fixture', { mode: 0o755 });
    await mkdir(join(root, 'claude-agent-acp'));
    vi.stubEnv('PATH', root);
    registerExternalAgents(
      app,
      new AgentRegistry(
        db,
        () => 'agent',
        () => '',
        probe,
      ),
    );
    const api = new ProjectAutomationApi({
      baseUrl: 'http://localhost',
      fetch: async (url) => {
        const result = await app.inject(String(url));
        return Response.json(result.json(), { status: result.statusCode });
      },
    });
    const plain = await api.externalAgents();
    expect(plain.presets.every((item) => !('onPath' in item))).toBe(true);
    const detected = await api.externalAgents(true);
    expect(detected).toEqual({
      agents: [],
      presets: plain.presets.map((item) => ({ ...item, onPath: item.preset === 'codex-acp' })),
    });
    expect(detected.presets.some((item) => item.onPath)).toBe(true);
    expect(JSON.stringify(detected)).not.toContain(root);
    expect(await api.externalAgents()).toEqual(plain);
    expect(probe).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
    await app.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('lists an exact Registry release and registers it once after installation', async () => {
  const installation = {
    id: 'example-agent',
    version: '1.2.3',
    distribution: 'binary',
    integrity: 'sha256',
  } as const;
  const name = 'Example Agent';
  const command = ['/managed/agents/example-agent/1.2.3/acp', '--json'];
  const install = vi.fn(async () => ({ installation, name, command }));
  const installer = {
    list: async () => ({ agents: [{ ...installation, name, description: 'Fixture' }] }),
    install,
  };
  const probe = vi.fn();
  const db = openDatabase(':memory:');
  const app = Fastify();
  try {
    let ids = 0;
    registerExternalAgents(
      app,
      new AgentRegistry(
        db,
        () => `agent_${++ids}`,
        () => new Date(0).toISOString(),
        probe,
        { installer },
      ),
    );
    const catalog = await app.inject('/api/v1/external-agents/registry');
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json()).toEqual({ agents: [{ ...installation, name, description: 'Fixture' }] });
    expect(install).not.toHaveBeenCalled();
    const fetchInstall = () =>
      app.inject({
        method: 'POST',
        url: '/api/v1/external-agents/registry/install',
        payload: { id: installation.id, version: installation.version },
      });
    const [a, b] = await Promise.all([fetchInstall(), fetchInstall()]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(a.json()).toMatchObject({ agentId: 'agent_1', name, command, installation });
    expect(b.json()).toEqual(a.json());
    expect((await app.inject('/api/v1/external-agents')).json().agents).toHaveLength(1);
    expect(install).toHaveBeenCalledTimes(1);
    expect(probe).not.toHaveBeenCalled();
  } finally {
    await app.close();
    db.close();
  }
});

test('reinstalling the same Registry version repairs an existing registration diagnosed as not_found', async () => {
  const installation = {
    id: 'codex-acp',
    version: '2.14.1',
    distribution: 'npx',
    integrity: 'registry',
  } as const;
  let attempts = 0;
  const install = vi.fn(async () => ({
    installation,
    name: 'Codex',
    command: [`/managed/codex-${++attempts}/codex-acp`],
  }));
  const installer = {
    list: async () => ({ agents: [{ ...installation, name: 'Codex', description: 'Codex ACP' }] }),
    install,
  };
  const probe = vi.fn(async () => ({ probeState: 'not_found' as const, detectedVersion: null }));
  const db = openDatabase(':memory:');
  const app = Fastify();
  try {
    let ids = 0;
    registerExternalAgents(
      app,
      new AgentRegistry(
        db,
        () => `agent_${++ids}`,
        () => new Date(0).toISOString(),
        probe,
        { installer },
      ),
    );
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/external-agents/registry/install',
      payload: { id: installation.id, version: installation.version },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      agentId: 'agent_1',
      command: ['/managed/codex-1/codex-acp'],
    });

    const checked = await app.inject({
      method: 'POST',
      url: '/api/v1/external-agents/agent_1/check',
      payload: {},
    });
    expect(checked.statusCode).toBe(200);
    expect(checked.json().probeState).toBe('not_found');

    const repaired = await app.inject({
      method: 'POST',
      url: '/api/v1/external-agents/registry/install',
      payload: { id: installation.id, version: installation.version },
    });
    expect(repaired.statusCode).toBe(200);
    expect(repaired.json()).toMatchObject({
      agentId: 'agent_1',
      command: ['/managed/codex-2/codex-acp'],
      probeState: 'not_checked',
    });
    expect(install).toHaveBeenCalledTimes(2);
    expect((await app.inject('/api/v1/external-agents')).json().agents).toHaveLength(1);
  } finally {
    await app.close();
    db.close();
  }
});

const target = 'linux-x86_64';
const id = 'fixture-coding-agent';
const version = '1.7.2';
const archive = 'https://fixture.example/agent.bin';
const name = 'Fixture ACP';
const description = 'Registry test data';

function registryFixture(distribution: unknown, payload?: Uint8Array<ArrayBuffer>) {
  const fetcher = vi.fn<typeof fetch>(async (url) => {
    if (url === ACP_REGISTRY_URL)
      return Response.json({ agents: [{ id, version, name, description, distribution }] });
    if (typeof url === 'string' && url.startsWith('https://fixture.example/agent.'))
      return new Response(payload);
    throw new Error('unexpected network request');
  });
  return fetcher;
}

const sha256 = (body: Uint8Array) => createHash('sha256').update(body).digest('hex');

test('installs the listed version despite an earlier broken release and rejects ambiguous duplicates', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const release = (version: string, hash = sha256(bytes)) => ({
    id,
    version,
    name,
    description,
    distribution: { binary: { [target]: { archive, cmd: './agent', sha256: hash } } },
  });
  const agents = [release('1.0.0', 'invalid'), release(version)];
  const root = await mkdtemp(join(tmpdir(), 'acp-registry-install-'));
  const installer = new AcpRegistryInstaller(root, {
    fetch: async (url) =>
      url === ACP_REGISTRY_URL ? Response.json({ agents }) : new Response(bytes),
    targets: [target],
    executable: async () => null,
  });
  try {
    expect((await installer.list()).agents).toMatchObject([{ id, version }]);
    expect((await installer.install({ id, version })).installation.version).toBe(version);
    agents.push(release(version, 'a'.repeat(64)));
    expect((await installer.list()).agents).toEqual([]);
    await expect(installer.install({ id, version })).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('checks the requested release and archive before writing or registering launch data', async () => {
  const executable = new Uint8Array([1, 2, 3, 4]);
  const registry = registryFixture(
    {
      binary: {
        [target]: { archive, cmd: './bin/agent', args: ['--acp'], sha256: sha256(executable) },
      },
    },
    executable,
  );
  const root = await mkdtemp(join(tmpdir(), 'acp-registry-install-'));
  const installDir = join(root, 'installed');
  try {
    const installer = new AcpRegistryInstaller(installDir, {
      fetch: registry,
      targets: [target],
      executable: async () => null,
    });
    expect((await installer.list()).agents).toEqual([
      { id, name, version, description, distribution: 'binary', integrity: 'sha256' },
    ]);
    expect(registry).toHaveBeenCalledTimes(1);
    await expect(installer.install({ id, version: '1.7.1' })).rejects.toMatchObject({
      code: 'REVISION_CONFLICT',
    });
    expect(registry.mock.calls.map(([url]) => url)).toEqual([ACP_REGISTRY_URL, ACP_REGISTRY_URL]);
    await expect(readdir(installDir)).rejects.toMatchObject({ code: 'ENOENT' });
    const result = await installer.install({ id, version });
    expect(result.installation).toEqual({
      id,
      version,
      distribution: 'binary',
      integrity: 'sha256',
    });
    expect(result.command).toEqual([
      expect.stringContaining(join('agent', 'bin', 'agent')),
      '--acp',
    ]);
    const [installed = ''] = result.command;
    expect(isAbsolute(installed)).toBe(true);
    expect(await readFile(installed)).toEqual(Buffer.from(executable));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('checks a declared SHA-256 before extraction and removes the incomplete install', async () => {
  const registry = registryFixture(
    {
      binary: {
        [target]: {
          archive: 'https://fixture.example/agent.tar.gz',
          cmd: 'agent',
          sha256: '0'.repeat(64),
        },
      },
    },
    new Uint8Array([255]),
  );
  const extract = vi.fn();
  const root = await mkdtemp(join(tmpdir(), 'acp-registry-checksum-'));
  try {
    const installer = new AcpRegistryInstaller(root, {
      fetch: registry,
      targets: [target],
      executable: async (name) => (name === 'tar' ? '/fixture/tar' : null),
      run: extract,
    });
    await expect(installer.install({ id, version })).rejects.toMatchObject({
      code: 'ACP_CHECKSUM_MISMATCH',
    });
    expect(extract).not.toHaveBeenCalled();
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32').each(['regular file', 'symlink'])(
  'extracts only supported archive entries after verifying their SHA-256 (%s)',
  async (entry) => {
    const root = await mkdtemp(join(tmpdir(), 'acp-registry-archive-'));
    try {
      const source = join(root, 'source');
      const target = join(root, 'bundle.tar.gz');
      const installDir = join(root, 'installed');
      await mkdir(source);
      if (entry === 'regular file') await writeFile(join(source, 'agent'), 'fixture archive');
      else await symlink('../../outside', join(source, 'agent'));
      execFileSync('tar', ['-czf', target, '-C', source, 'agent']);
      const bytes = Uint8Array.from(await readFile(target));
      const registry = registryFixture(
        {
          binary: {
            'linux-x86_64': {
              archive: 'https://fixture.example/agent.tar.gz',
              cmd: 'agent',
              sha256: sha256(bytes),
            },
          },
        },
        bytes,
      );
      const installer = new AcpRegistryInstaller(installDir, {
        fetch: registry,
        targets: ['linux-x86_64'],
      });
      if (entry === 'regular file') {
        const {
          command: [installed = ''],
        } = await installer.install({ id, version });
        expect(await readFile(installed, 'utf8')).toBe('fixture archive');
      } else {
        await expect(installer.install({ id, version })).rejects.toMatchObject({
          code: 'ACP_ARCHIVE_INVALID',
        });
        expect(await readdir(installDir)).toEqual([]);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test('a pinned npm registry installation launches only the exact installed manifest executable', async () => {
  const packageName = '@fixture/test-agent';
  const packageVersion = '2.5.1';
  const registry = registryFixture({
    npx: { package: `${packageName}@${packageVersion}`, args: ['acp'], env: { FIXTURE_FLAG: '1' } },
  });
  const root = await mkdtemp(join(tmpdir(), 'acp-registry-npm-'));
  try {
    let installedVersion = '3.0.0';
    const runner = vi.fn(async (_: string, __: string[], { cwd }: { cwd: string }) => {
      const folder = join(cwd, 'node_modules', packageName);
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, 'package.json'),
        JSON.stringify({ name: packageName, version: installedVersion, bin: 'cli.js' }),
      );
      await writeFile(join(folder, 'cli.js'), '// fixture');
      return '';
    });
    const installer = new AcpRegistryInstaller(root, {
      fetch: registry,
      targets: [],
      executable: async (name) => (name === 'npm' ? '/fixture/npm' : null),
      run: runner,
    });
    expect((await installer.list()).agents[0]).toMatchObject({
      version,
      distribution: 'npx',
      integrity: 'registry',
    });
    await expect(installer.install({ id, version })).rejects.toMatchObject({
      code: 'ACP_INSTALL_FAILED',
    });
    expect(await readdir(root)).toEqual([]);
    installedVersion = packageVersion;
    const result = await installer.install({ id, version });
    expect(runner).toHaveBeenCalledTimes(2);
    expect(runner.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining(['--ignore-scripts', `${packageName}@${packageVersion}`]),
    );
    expect(result.command).toEqual([
      process.execPath,
      expect.stringContaining(join('test-agent', 'cli.js')),
      'acp',
    ]);
    expect(result.environment).toEqual({ FIXTURE_FLAG: '1' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('uses the requested pinned uv package and its install-local executable', async () => {
  const packageName = 'fixture_uv';
  const registry = registryFixture({ uvx: { package: `${packageName}@${version}` } });
  const root = await mkdtemp(join(tmpdir(), 'acp-registry-uv-'));
  try {
    const runner = vi.fn(
      async (_: string, args: string[], options?: { env?: NodeJS.ProcessEnv }) => {
        if (args.includes('list')) return `fixture-uv v${version}`;
        const bin = options?.env?.UV_TOOL_BIN_DIR;
        if (!bin) throw new Error('missing isolated bin');
        await mkdir(bin, { recursive: true });
        const command = join(bin, packageName + (process.platform === 'win32' ? '.exe' : ''));
        await writeFile(command, 'fixture');
        await chmod(command, 0o700);
        return '';
      },
    );
    const installer = new AcpRegistryInstaller(root, {
      fetch: registry,
      targets: [],
      executable: async (name) => (name === 'uv' ? '/fixture/uv' : null),
      run: runner,
    });
    const result = await installer.install({ id, version });
    expect(result.installation).toMatchObject({ distribution: 'uvx', version });
    expect(runner.mock.calls[0]?.[1]).toContain(`${packageName}==${version}`);
    expect(result.command[0]).toContain(join('bin', packageName));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

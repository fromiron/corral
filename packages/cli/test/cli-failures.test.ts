import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCorralServer } from '@corral/server';
import { openReadOnlyDatabase } from '@corral/storage-sqlite';
import { linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { type CliIO, runCli } from '../src/index.ts';

const directories: string[] = [];
const holders: Server[] = [];
afterEach(async () => {
  for (const holder of holders.splice(0)) await new Promise((done) => holder.close(done));
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});
function workspace() {
  const path = mkdtempSync(join(tmpdir(), 'corral-cli-failures-'));
  directories.push(path);
  return path;
}
function studioFixture(cwd: string) {
  const directory = join(cwd, 'studio');
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'index.html'), '<head></head>');
  return directory;
}
function teamFile(cwd: string) {
  const path = join(cwd, 'team.json');
  writeFileSync(path, JSON.stringify(linearCorral(['writer'])));
  return path;
}
function holdPort(): Promise<number> {
  const holder = createServer();
  holders.push(holder);
  return new Promise((done) =>
    holder.listen(0, '127.0.0.1', () => done((holder.address() as { port: number }).port)),
  );
}
async function cli(args: string[], cwd: string, extra: Partial<CliIO> = {}) {
  const output: string[] = [];
  const code = await runCli(args, {
    cwd,
    write: (line) => output.push(line),
    signal: new AbortController().signal,
    ...extra,
  });
  return { code, output };
}

describe('argument failures say what was wrong', () => {
  it('names an unknown option and a missing value', async () => {
    const cwd = workspace();
    expect(await cli(['--bogus'], cwd)).toEqual({
      code: 1,
      output: ['Unknown option --bogus. See corral --help.'],
    });
    expect(await cli(['run', 'team.json', '--port'], cwd)).toEqual({
      code: 1,
      output: ['--port needs a value. See corral --help.'],
    });
  });

  it('prints the usage for --help', async () => {
    const { code, output } = await cli(['--help'], workspace());
    expect(code).toBe(0);
    expect(output.join('\n')).toContain('--text <brief>');
  });

  it('refuses a port that is not a number', async () => {
    const cwd = workspace();
    expect(
      await cli(['dev', '--port', 'abc', '--static', studioFixture(cwd), '--demo'], cwd),
    ).toEqual({ code: 1, output: ['--port must be a whole number from 0 to 65535.'] });
  });

  it('says which file is missing or not JSON without echoing its path', async () => {
    const cwd = workspace();
    expect(await cli(['validate', join(cwd, 'missing.json')], cwd)).toEqual({
      code: 1,
      output: ['The Corral file does not exist.'],
    });
    writeFileSync(join(cwd, 'broken.json'), '{');
    expect(await cli(['validate', join(cwd, 'broken.json')], cwd)).toEqual({
      code: 1,
      output: ['The Corral file is not valid JSON.'],
    });
  });

  it('distinguishes a missing evaluation suite from an unreadable JSON document', async () => {
    const cwd = workspace();
    const missing = await cli(['eval', 'missing.json', '--demo'], cwd);
    expect(missing.code).toBe(1);
    expect(missing.output.join(' ')).toMatch(/suite.*does not exist/i);
    const directory = await cli(['eval', cwd, '--demo'], cwd);
    expect(directory.output.join(' ')).toMatch(/suite.*not a file/i);
  });

  it('says when the folder has no workspace to inspect', async () => {
    const cwd = workspace();
    expect(await cli(['inspect', 'run_x'], cwd)).toEqual({
      code: 1,
      output: ['This folder has no Corral workspace. Use --workspace <dir>.'],
    });
  });
});

describe('the brief is a file with --input and text with --text', () => {
  it('points a missing --input file to --text', async () => {
    const cwd = workspace();
    expect(await cli(['run', teamFile(cwd), '--input', 'hello', '--demo'], cwd)).toEqual({
      code: 1,
      output: ['The --input file does not exist. To pass the brief as text, use --text <brief>.'],
    });
    expect(
      await cli(['run', teamFile(cwd), '--input', 'a.txt', '--text', 'hello', '--demo'], cwd),
    ).toEqual({ code: 1, output: ['Use --input <file> or --text <brief>, not both.'] });
  });

  it('runs with the --text brief as given', async () => {
    const cwd = workspace();
    const { code } = await cli(
      [
        'run',
        teamFile(cwd),
        '--text',
        'hello from text',
        '--demo',
        '--port',
        '0',
        '--static',
        studioFixture(cwd),
      ],
      cwd,
    );
    expect(code).toBe(0);
    const db = openReadOnlyDatabase(join(cwd, '.corral', 'corral.db'));
    try {
      const rows = db.prepare('SELECT snapshot_json FROM runs').all() as {
        snapshot_json: string;
      }[];
      expect(rows.map((row) => JSON.parse(row.snapshot_json).definition.input.brief)).toEqual([
        'hello from text',
      ]);
    } finally {
      db.close();
    }
  });
});

describe('ports', () => {
  it('takes a free port when the default one is busy and no --port is given', async () => {
    const cwd = workspace();
    const busy = await holdPort();
    const { code, output } = await cli(
      ['run', teamFile(cwd), '--demo', '--static', studioFixture(cwd)],
      cwd,
      { defaultPort: busy },
    );
    expect(code).toBe(0);
    const session = output.find((line) => line.startsWith('Studio session: '));
    expect(new URL(session?.slice('Studio session: '.length) ?? '').port).not.toBe(String(busy));
  });

  it('fails on a busy --port before building Studio or opening the workspace', async () => {
    const cwd = workspace();
    const busy = await holdPort();
    const { code, output } = await cli(
      ['run', teamFile(cwd), '--demo', '--port', String(busy)],
      cwd,
    );
    expect(code).toBe(1);
    expect(output).toEqual([
      `Port ${busy} is already in use. Stop the server using it or choose another port (0 picks a free one).`,
    ]);
  });
});

describe('start-up failures name their cause', () => {
  it('names a damaged config.json', async () => {
    const cwd = workspace();
    mkdirSync(join(cwd, '.corral'));
    writeFileSync(join(cwd, '.corral', 'config.json'), '{"schemaVer');
    const { code, output } = await cli(
      ['run', teamFile(cwd), '--demo', '--port', '0', '--static', studioFixture(cwd)],
      cwd,
    );
    expect(code).toBe(1);
    expect(output).toEqual([expect.stringMatching(/^\.corral\/config\.json cannot be read/)]);
  });

  it('says when another server has the workspace open', async () => {
    const cwd = workspace();
    const owner = await startCorralServer({
      workspace: cwd,
      port: 0,
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    });
    try {
      const { code, output } = await cli(
        ['run', teamFile(cwd), '--demo', '--port', '0', '--static', studioFixture(cwd)],
        cwd,
      );
      expect(code).toBe(1);
      expect(output).toEqual([
        'This workspace is already open in another Corral server. Stop that server or choose another folder.',
      ]);
    } finally {
      await owner.close();
    }
  });
});

it('dev says it stopped when it is interrupted', async () => {
  const cwd = workspace();
  const controller = new AbortController();
  const output: string[] = [];
  const code = await runCli(['dev', '--demo', '--port', '0', '--static', studioFixture(cwd)], {
    cwd,
    signal: controller.signal,
    write: (line) => {
      output.push(line);
      if (line.startsWith('Studio session: ')) controller.abort();
    },
  });
  expect(code).toBe(0);
  expect(output.at(-1)).toBe('Corral stopped.');
});

it('does not blame the workspace for a file error after start-up', async () => {
  const cwd = workspace();
  writeFileSync(join(cwd, 'single.corral.json'), JSON.stringify(linearCorral(['writer'])));
  writeFileSync(
    join(cwd, 'suite.json'),
    JSON.stringify({
      schemaVersion: '0.1',
      briefs: [{ id: 'answer', brief: 'Answer briefly.' }],
      variants: [{ id: 'single', corral: 'single.corral.json' }],
    }),
  );
  writeFileSync(join(cwd, 'blocker'), 'a file, not a folder');
  const { code, output } = await cli(
    ['eval', 'suite.json', '--demo', '--out', join('blocker', 'report.json')],
    cwd,
  );
  expect(code).toBe(1);
  expect(output.at(-1)).toBe(
    'Command failed. Check the input, workspace, port and local model setup.',
  );
});

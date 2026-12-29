import { spawn } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { CodeEngine } from '../src/index.ts';

const binding = { workspace: 'workspace', generation: 1, root: 'copy', revision: 'a' };
const request = { op: 'outline' as const, files: [{ path: 'src/a.ts', text: 'const a=1' }] };
const launcher = () =>
  spawn(
    process.execPath,
    [
      '-e',
      `
const input=require('node:readline').createInterface({input:process.stdin});
input.on('line',line=>{
 const {op,id,query}=JSON.parse(line);
 if(query==='crash') process.exit(1);
 if(query==='wait') return;
 const answer=op==='hello'?{id,protocol:1,parser:'corral-graph-1',languages:Array.from({length:31},(_,i)=>({id:'language'+i,extensions:['ext'+i],graph:false})),rules:60}:
   {id:query==='late'?id-1:id,items:[{file:'src/a.ts',name:String(id),line:1,column:0,kind:'value'}],truncated:false,unsupported:[],rules:[],summary:{files:1,errors:[],matches:1}};
 console.log(JSON.stringify(answer));
});
`,
    ],
    { stdio: 'pipe' },
  );
it('rechecks access on a cache hit, isolates generations and stops the idle resident', async () => {
  const launch = vi.fn(launcher);
  const engine = new CodeEngine({ launch, helper: () => process.execPath, idleMs: 50 });
  const allow = vi.fn();
  try {
    const a = await engine.query(binding, request, allow);
    expect(await engine.query(binding, request, allow)).toEqual(a);
    await expect(
      engine.query(binding, request, () => {
        throw Error('denied');
      }),
    ).rejects.toThrow('denied');
    expect(allow).toHaveBeenCalledTimes(2);
    expect(await engine.query({ ...binding, generation: 2 }, request, allow)).not.toEqual(a);
    expect(launch).toHaveBeenCalledTimes(1);
    await expect
      .poll(
        () => launch.mock.results[0]?.value.signalCode ?? launch.mock.results[0]?.value.exitCode,
      )
      .not.toBeNull();
    await engine.query({ ...binding, revision: 'b' }, request, allow);
    expect(launch).toHaveBeenCalledTimes(2);
  } finally {
    await engine.close();
  }
});
it('rejects invalid replies, disconnects and cancellation and recovers only on a new request', async () => {
  const launch = vi.fn(launcher);
  const engine = new CodeEngine({ launch, helper: () => process.execPath });
  try {
    for (const query of ['late', 'crash'])
      await expect(engine.query(binding, { ...request, query }, () => {})).rejects.toThrow();
    const abort = new AbortController();
    const reading = engine.query(binding, { ...request, query: 'wait' }, () => {}, abort.signal);
    await expect.poll(() => launch.mock.calls.length).toBe(3);
    abort.abort();
    await expect(reading).rejects.toThrow();
    expect((await engine.query(binding, request, () => {})).items).toHaveLength(1);
    expect(launch).toHaveBeenCalledTimes(4);
  } finally {
    await engine.close();
  }
  await expect(engine.query(binding, request, () => {})).rejects.toThrow();
});
it('does not start a helper without a grant and reports an unbuilt checkout', async () => {
  const launch = vi.fn(launcher);
  const engine = new CodeEngine({ launch, helper: () => null });
  await expect(
    engine.query(binding, request, () => {
      throw Error('denied');
    }),
  ).rejects.toThrow('denied');
  await expect(engine.query(binding, request, () => {})).rejects.toThrow(/unavailable/);
  expect(launch).not.toHaveBeenCalled();
  await engine.close();
});

it('interprets scan records despite exit 0, refuses missing data and keeps source bytes private', async () => {
  const { scanVerdict, cliVerdict } = await import('../src/index.ts');
  const file = { path: 'src/a.ts', text: 'debugger;\n' };
  const hit = {
    file: file.path,
    lang: 'typescript',
    ruleId: 'no-debugger' as const,
    severity: 'error' as const,
    message: 'removed from the report',
    range: {
      start: { line: 0, column: 0 },
      end: { line: 0, column: 9 },
      byteOffset: [0, 9] as [number, number],
    },
  };
  const rules = ['no-debugger', 'no-empty-catch'] as const;
  const line = (...rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  const summary = { files: 1, matches: 1, errors: [], fixable: 0 };
  const report = cliVerdict(0, line(hit, { summary }), [file], rules);
  expect(report).toMatchObject({
    verdict: 'fail',
    findings: [{ line: 1, column: 1, severity: 'error' }],
    rules: [
      { ruleId: 'no-debugger', verdict: 'fail', count: 1 },
      { ruleId: 'no-empty-catch', verdict: 'pass', count: 0 },
    ],
  });
  expect(JSON.stringify(report)).not.toContain('debugger;');
  expect(JSON.stringify(report)).not.toContain(hit.message);
  for (const severity of ['info', 'warning'])
    expect(cliVerdict(0, line({ ...hit, severity }, { summary }), [file], rules).verdict).toBe(
      severity,
    );
  for (const output of [
    line(hit),
    line({ summary }),
    line(hit, { summary: { ...summary, errors: ['file unreadable'] } }),
    line({ ...hit, file: 'other.ts' }, { summary }),
    line({ ...hit, range: { ...hit.range, byteOffset: [1, 4000] } }, { summary }),
  ])
    expect(cliVerdict(0, output, [file], rules).verdict).toBe('inconclusive');
  expect(cliVerdict(1, line(hit, { summary }), [file], rules).verdict).toBe('inconclusive');
  expect(
    scanVerdict(
      {
        id: 1,
        summary: { files: 1, matches: 1, errors: [] },
        items: [hit],
        unsupported: [],
        truncated: true,
        rules: [...rules],
      },
      [file],
    ).verdict,
  ).toBe('inconclusive');
});
it('never labels a fully unsupported request as a passing check', async () => {
  const { scanVerdict } = await import('../src/index.ts');
  expect(
    scanVerdict(
      {
        id: 1,
        summary: { files: 0, matches: 0, errors: [] },
        items: [],
        unsupported: ['note.txt'],
        truncated: false,
        rules: [],
      },
      [{ path: 'note.txt', text: 'note' }],
    ),
  ).toMatchObject({ verdict: 'inconclusive', unsupported: 1, files: 0 });
});

it('fits sixteen fully escaped 1 MiB files into bounded helper frames and merges coverage', async () => {
  const launch = () =>
    spawn(
      process.execPath,
      [
        '-e',
        `
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      if (Buffer.byteLength(line)+1 > 16*1024*1024) process.exit(1);
      const {op,id,files}=JSON.parse(line);
      const items=files?.flatMap(({path})=>Array.from({length:40},()=>({file:path,line:1,column:0})));
      console.log(JSON.stringify(op==='hello'?{id,protocol:1,parser:'corral-graph-1',languages:Array(31),rules:60}:
        {id,items:items.slice(0,512),unsupported:[],truncated:items.length>512,rules:[],summary:{files:files.length,errors:[],matches:Math.min(512,items.length)}}));
    });
  `,
      ],
      { stdio: 'pipe' },
    );
  const engine = new CodeEngine({ helper: () => process.execPath, launch });
  try {
    const files = Array.from({ length: 16 }, (_, i) => ({
      path: 'file' + i + '.ts',
      text: '\u0001'.repeat(1024 * 1024),
    }));
    const reply = await engine.query(binding, { op: 'outline', files }, () => {});
    expect(reply.summary).toEqual({ files: 16, errors: [], matches: 512 });
    expect(reply.truncated).toBe(true);
    expect(reply.items.at(-1)?.file).toBe('file12.ts');
    await expect(
      engine.query(
        binding,
        { op: 'outline', files: [{ path: 'large.ts', text: 'x'.repeat(1024 * 1024 + 1) }] },
        () => {},
      ),
    ).rejects.toThrow(/input too large/i);
  } finally {
    await engine.close();
  }
});

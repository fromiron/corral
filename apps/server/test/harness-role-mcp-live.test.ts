import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunEvent } from '@corral/contracts';
import { InProcessTransport, waitForProjection } from '@corral/core';
import { Gate, linearCorral, ScriptedAgentAdapter } from '@corral/testkit';
import { getCurrentTools } from '@earendil-works/pi-ai';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/app.ts';
import {
  FAKE_PROFILES,
  type FauxResponseStep,
  fakeOpenAI,
  fauxAssistantMessage,
  fauxToolCall,
} from '../src/testing.ts';
import { oauthFixture } from './fixtures/mcp-oauth.ts';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function setup(
  roles: string[] = ['researcher'],
  registration: 'reviewed' | 'personal' = 'reviewed',
) {
  const root = mkdtempSync(join(tmpdir(), 'corral-role-mcp-live-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  execFileSync('git', ['init', '-q', source]);
  execFileSync('git', [
    '-C',
    source,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'fixture',
  ]);
  const workspace = join(root, 'workspace');
  mkdirSync(join(workspace, '.corral'), { recursive: true });
  writeFileSync(
    join(workspace, '.corral', 'config.json'),
    JSON.stringify({
      schemaVersion: '0.1',
      modelProfiles: FAKE_PROFILES,
    }),
  );
  const fixture = await oauthFixture({ requireBearer: registration === 'reviewed' });
  cleanup.push(fixture.close);
  const token = 'role-mcp-live-bootstrap-0123456789abcdef';
  const fake = fakeOpenAI({ configDir: join(root, 'config'), codexLogin: {} });
  const server = await startCorralServer({
    workspace,
    worktreeRoot: join(root, 'worktrees'),
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    live: fake.live,
  });
  cleanup.push(() => server.close());
  const login = await fetch(`${server.url}/api/v1/session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: server.url },
    body: JSON.stringify({ token }),
  });
  const headers = {
    'content-type': 'application/json',
    origin: server.url,
    cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
    'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
  };
  const raw = async (path: string, body?: unknown, method = body ? 'POST' : 'GET') => {
    const response = await fetch(`${server.url}/api/v1${path}`, {
      headers,
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return {status:response.status,body:await response.json()};
  };
  const call = async (path:string,body?:unknown,method=body?'POST':'GET')=>{
    const result=await raw(path,body,method);
    expect(result.status,`${method} ${path}: ${JSON.stringify(result.body)}`).toBeLessThan(300);
    return result.body;
  };
  await call('/projects/default/workspace', { path: source }, 'PUT');
  await call('/projects/default/workspace', { trusted: true }, 'PATCH');
  const config = await call('/harness/projects/default/mcp', {
    expectedRevision: 0,
    operationId: 'add-docs',
    draft: {
      enabled: true,
      name: 'Docs',
      transport: 'http',
      url: fixture.url,
      exposure: 'direct',
      timeoutMs: 5000,
      auth: { kind: registration === 'reviewed' ? 'bearer' : 'none' },
    },
  });
  const serverId: string = config.mcpServers[0].id;
  const path = `/harness/projects/default/mcp-servers/${serverId}`;
  const { fingerprint } = await call(`${path}/launch`);
  if (registration === 'reviewed') {
    await call(`${path}/trust`, { fingerprint, trusted: true }, 'PUT');
    await call(`${path}/auth`, { action: 'bearer', fingerprint, token: 'fixture-access-0' });
  }
  const probeTools = async (operationId: string) => {
    const result = await call(`${path}/probe`, { operationId, configRevision: 1, fingerprint });
    return result.tools.map((tool: { name: string }) => tool.name).sort();
  };
  const echo = `mcp__${serverId}__echo`,
    edit = `mcp__${serverId}__edit`,
    archive = `mcp__${serverId}__archive`;
  await call(
    '/harness/profiles/docs',
    {
      expectedRevision: 0,
      profile: {
        name: 'Docs',
        policy: 'trusted-native',
        resources: [],
        startupCommands: [],
        // Include the future name: it must be the role, not the profile, that excludes it.
        allowedTools: ['write_artifact', 'submit_result', echo, edit, archive],
        mcpServerIds: [serverId],
      },
    },
    'PUT',
  );
  const definition = linearCorral(roles);
  for (const role of definition.roles) role.modelProfile = 'model-b';
  definition.roles[0]!.harness = { profileId: 'docs', revision: 1 };
  definition.roles[0]!.mcpTools = [{ serverId, name: echo }];
  const saved = await call('/corrals', { definition });
  const {
    session: { sessionId },
  } = await call('/sessions', { projectId: 'default', title: 'Role tools' });
  await call(`/sessions/${sessionId}/worktree`, {});
  const transport = new InProcessTransport(server.coordinator);
  const start = async (commandId: string) => {
    const { runId } = await call('/runs', {
      schemaVersion: '0.1',
      commandId,
      corralId: saved.record.corralId,
      definitionRevision: 1,
      sessionId,
      mode: 'live',
    });
    const events: RunEvent[] = [];
    cleanup.push(transport.subscribe(runId, 0, { onEvent: (event) => events.push(event) }));
    const settled = () =>
      waitForProjection(
        transport,
        runId,
        (p) =>
          ['succeeded', 'failed', 'cancelled'].includes(p.status) ||
          Object.values(p.approvals).some((a) => a.status === 'pending'),
      );
    return { runId: runId as string, events, settled };
  };
  return {
    raw,root,source,server,corralId:saved.record.corralId,
    start,
    call,
    fixture,
    transport,
    fake,
    echo,
    edit,
    archive,
    probeTools,
    sessionId,
    serverId,
  };
}

function lifecycle(events: RunEvent[], name: string) {
  const request = events.find(
    (event) => event.type === 'tool.requested' && event.payload.name === name,
  );
  if (request?.type !== 'tool.requested') return [];
  return events.filter(
    (event) =>
      'toolCallId' in event.payload &&
      event.payload.toolCallId === request.payload.toolCallId &&
      event.type.startsWith('tool.'),
  );
}

it('runs a personally added MCP server without a separate launch approval', async () => {
  const s = await setup(['researcher'], 'personal');
  s.fake.answerWith('Read docs.', { mcpCall: { name: s.echo, args: {} } });
  const run = await s.start('personally-added');
  const final = await run.settled();
  expect(final.status).toBe('succeeded');
  expect(s.fixture.mcpCalls).toBe(1);
  expect(lifecycle(run.events, s.echo).at(-1)?.type).toBe('tool.finished');
  expect(run.events.some((event) => event.type === 'approval.requested')).toBe(false);
  expect(await s.probeTools('inspect-personal')).toContain(s.echo);
  const actual = await s.call(`/runs/${run.runId}/registered-executions`);
  expect(actual.executions.map((r: { executionTrust: unknown }) => r.executionTrust)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        source: 'personal',
        reviewRef: expect.stringMatching(/^personal_/),
        launchedCommand: [s.serverId, 'echo'],
      }),
    ]),
  );
  expect(
    lifecycle(run.events, s.echo).find((e) => e.type === 'tool.authorized')?.payload,
  ).toMatchObject({
    contentEvidence: { source: 'personal', digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
  });
});

it('adding another MCP server preserves other roles’ effective policy and working connection', async () => {
  const s = await setup();
  await s.call(
    '/harness/profiles/writer',
    {
      expectedRevision: 0,
      profile: {
        name: 'Writer',
        policy: 'strict',
        allowedTools: ['read'],
        resources: [],
        startupCommands: [],
      },
    },
    'PUT',
  );
  const writer = () =>
    s.call('/harness/preview', {
      projectId: 'default',
      roleId: 'writer',
      binding: { profileId: 'writer', revision: 1 },
    });
  const before = (await writer()).snapshot;
  expect(before).toMatchObject({ policy: 'strict', allowedTools: ['read'] });
  const defaults = await s.call('/harness/defaults/project/default');
  const profiles = await s.call('/harness/profiles');
  await s.call('/harness/projects/default/mcp', {
    expectedRevision: 1,
    operationId: 'add-another',
    draft: {
      name: 'Another server',
      enabled: true,
      transport: 'http',
      url: s.fixture.url,
      auth: { kind: 'none' },
      exposure: 'direct',
      timeoutMs: 5000,
    },
  });
  expect((await writer()).snapshot).toEqual(before);
  expect(await s.call('/harness/defaults/project/default')).toEqual(defaults);
  expect(await s.call('/harness/profiles')).toEqual(profiles);
  s.fake.answerWith('Read docs.', { mcpCall: { name: s.echo, args: {} } });
  const run = await s.start('same-researcher');
  expect((await run.settled()).status).toBe('succeeded');
  expect(s.fixture.mcpCalls).toBe(1);
});

it.each(['edit', 'archive'] as const)(
  'executes the selected echo but blocks %s when the same team runs again',
  async (unpicked) => {
    const s = await setup();
    expect(await s.probeTools('initial')).toEqual([s.echo, s.edit]);
    expect(s.fixture.mcpCalls).toBe(0);
    s.fake.answerWith('Read docs.', { mcpCall: { name: s.echo, args: {} } });
    const selected = await s.start('selected');
    expect((await selected.settled()).status).toBe('succeeded');
    expect(lifecycle(selected.events, s.echo).map((event) => event.type)).toEqual([
      'tool.requested',
      'tool.allowed',
      'tool.authorized',
      'tool.started',
      'tool.finished',
    ]);
    expect(s.fixture.mcpCalls).toBe(1);

    if (unpicked === 'archive') {
      s.fixture.enableExtraTool(true);
      expect(await s.probeTools('after-add')).toEqual([s.archive, s.echo, s.edit]);
    }
    s.fake.answerWith('No such tool available.', { mcpCall: { name: s[unpicked], args: {} } });
    const run = await s.start('unpicked');
    const final = await run.settled();
    expect(lifecycle(run.events, s[unpicked]).map((event) => event.type)).toEqual([
      'tool.requested',
      'tool.blocked',
    ]);
    expect(s.fixture.mcpCalls).toBe(1);
    expect(final.status).toBe('succeeded');
    const registered = run.events.findLast(
      (event) => event.type === 'harness.loaded' || event.type === 'harness.tools_updated',
    );
    expect(
      registered?.payload.tools
        .filter((tool) => tool.name.startsWith('mcp__'))
        .map((tool) => tool.name),
    ).toEqual([s.echo]);
  },
);

it('offers echo to the researcher but not the unbound writer in the same live run', async () => {
  const s = await setup(['researcher', 'writer']);
  const offered: string[][] = [];
  const attempt: FauxResponseStep = (context) => {
    offered.push(
      getCurrentTools(context.messages)
        .map((tool) => tool.name)
        .filter((name) => name.startsWith('mcp__')),
    );
    return fauxAssistantMessage([fauxToolCall(s.echo, {})], { stopReason: 'toolUse' });
  };
  const submit: FauxResponseStep = (context) => {
    const result = context.messages.findLast(
      (m) => m.role === 'toolResult' && m.toolName === 'write_artifact',
    );
    const part =
      result?.role === 'toolResult' && !result.isError
        ? result.content.find((p) => p.type === 'text')
        : null;
    if (!part) throw new Error('Missing artifact for role handoff');
    return fauxAssistantMessage(
      [
        fauxToolCall('submit_result', {
          artifactVersionIds: [JSON.parse(part.text).artifactVersionId],
        }),
      ],
      { stopReason: 'toolUse' },
    );
  };
  s.fake.setResponses([
    ...['Research notes.', 'Writer reply.'].flatMap((text) => [
      attempt,
      fauxAssistantMessage([fauxToolCall('write_artifact', { text })], { stopReason: 'toolUse' }),
      submit,
    ]),
    fauxAssistantMessage('Done.'),
  ]);
  const run = await s.start('two-roles');
  const final = await run.settled();
  expect(final.status).toBe('succeeded');
  expect(offered).toEqual([[s.echo], []]);
  expect(s.fixture.mcpCalls).toBe(1);
});

it('records cancellation of the in-flight echo and discards its late reply', async () => {
  const s = await setup();
  const hold = s.fixture.holdNextCall();
  try {
    s.fake.answerWith('Must not publish.', { mcpCall: { name: s.echo, args: {} } });
    const run = await s.start('will-cancel');
    await expect.poll(() => s.fixture.mcpCalls).toBe(1);
    const started = lifecycle(run.events, s.echo).find((e) => e.type === 'tool.started');
    if (!started) throw new Error('In-flight echo must have a recorded tool.started');
    const cancelled = await s.transport.sendCommand({
      schemaVersion: '0.1',
      runId: run.runId,
      commandId: 'stop-echo',
      type: 'cancel',
      payload: { scope: { kind: 'run' }, reason: 'Stop the pending docs request.' },
    });
    expect(cancelled.status).toBe('accepted');
    expect((await run.settled()).status).toBe('cancelled');
    const requests = s.fake.seen.tokens.length;
    hold.release.open();
    await hold.replied.wait();
    const { projection } = await s.transport.getSnapshot(run.runId);
    expect(
      run.events.filter(
        (e) => e.type === 'effect.settled' && e.payload.effectId === started.payload.effectId,
      ),
    ).toMatchObject([{ payload: { outcome: 'cancelled' } }]);
    expect(
      lifecycle(run.events, s.echo).some((e) => e.type === 'tool.finished' && !e.payload.error),
    ).toBe(false);
    expect(projection.status).toBe('cancelled');
    expect(projection.artifacts).toEqual({});
    expect(s.fake.seen.tokens).toHaveLength(requests);
  } finally {
    hold.release.open();
  }
});

const addPath='/harness/projects/default/mcp-add';
type Setup=Awaited<ReturnType<typeof setup>>;
const addInput=(s:Setup,commandId:string)=>({
  commandId,draft:{transport:'http' as const,url:s.fixture.url,auth:{kind:'none' as const},enabled:true,name:'Project connection',exposure:'direct' as const,timeoutMs:10000},
  roles:[{target:{kind:'team_role' as const,corralId:s.corralId,roleId:'researcher'},allowTrustedNative:false}],
});
const prepareAdd=async(s:Setup,request:Record<string,unknown>)=>{
  const preview=await s.call(addPath+'/preview',request);
  return {...request,expectedState:preview.stateHash};
};

it.each(['stdio','http'] as const)('one-flow %s registration discovers exact tools and the next agent calls one',async transport=>{
  const s=await setup(['researcher'],'personal');
  const base=addInput(s,'one_flow');
  const entry=join(s.root,'installed-server.cjs');
  writeFileSync(entry,`require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);if(q.id===undefined)return;const result=q.method==='initialize'?{protocolVersion:q.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}:q.method==='tools/list'?{tools:[{name:'echo',inputSchema:{type:'object',properties:{}}}]}:{content:[{type:'text',text:'fixture result'}]};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,result})+'\\n');});`);
  const draft=transport==='stdio'?{name:'Installed',transport,argv:[process.execPath,entry],enabled:true,exposure:'direct',timeoutMs:10000}:base.draft;
  const command=await prepareAdd(s,{...base,draft});
  const receipt=await s.call(addPath,command);
  const echo=`mcp__${receipt.serverId}__echo`;
  expect(receipt).toMatchObject({commandId:base.commandId,state:'usable',registration:{source:'personal',enabled:true},discovery:{state:'listed'},roles:[{target:base.roles[0]!.target,policyBefore:'trusted-native',policyAfter:'trusted-native',grantedTools:expect.arrayContaining([echo])}],previousDefault:{binding:null},projectDefault:{revision:1}});
  expect((await s.call('/harness/defaults/project/default')).binding).toEqual(receipt.projectDefault.binding);
  s.fixture.enableExtraTool(true);
  s.fake.answerWith('Read docs.',{mcpCall:{name:echo,args:{}}});
  const next=await s.start('use_one_flow');
  expect((await next.settled()).status).toBe('succeeded');
  expect(lifecycle(next.events,echo).some(e=>e.type==='tool.authorized')).toBe(true);
  const effective=s.server.coordinator.getRunSnapshot(next.runId)!.harnesses!.researcher!;
  expect(effective.allowedTools).not.toContain(`mcp__${receipt.serverId}__archive`);
},120000);

it('one-flow refuses an untrusted folder before discovery and changes nothing',async()=>{
  const s=await setup(['researcher'],'personal');
  const input=await prepareAdd(s,addInput(s,'untrusted_add'));
  await s.call('/projects/default/workspace',{trusted:false},'PATCH');
  let calls=0;s.fixture.delayTools(async()=>{calls++;});
  expect(await s.raw(addPath,input)).toMatchObject({status:403,body:{error:{code:'REPOSITORY_TRUST_REQUIRED',recovery:{kind:'review_repository_trust'}}}});
  expect(calls).toBe(0);
  expect((await s.call('/harness/projects/default/tools')).revision).toBe(1);
  expect((await s.call('/harness/defaults/project/default')).revision).toBe(0);
});

it.each(['empty roles','sign in','no inventory'] as const)('one-flow saves an honest incomplete result for %s',async kind=>{
  const s=await setup(['researcher'],'personal'),base=addInput(s,'incomplete');
  const request={...base,roles:kind==='empty roles'?[]:base.roles,draft:{...base.draft,...(kind==='sign in'?{auth:{kind:'bearer'}}:{}),...(kind==='no inventory'?{url:'http://127.0.0.1:1/mcp'}:{})}};
  const receipt=await s.call(addPath,await prepareAdd(s,request));
  expect(receipt).toMatchObject({state:'saved',reason:kind==='empty roles'?'no_eligible_role':kind==='sign in'?'needs_sign_in':'discovery_failed',registration:{source:'personal',enabled:true}});
  expect(receipt.roles.flatMap((r:{grantedTools:string[]})=>r.grantedTools)).toEqual([]);
});

it('one-flow detects a concurrent profile edit during discovery and rolls back the add and binding',async()=>{
  const s=await setup(['researcher'],'personal');
  const request=await prepareAdd(s,addInput(s,'concurrent_add'));
  const listed=new Gate(),release=new Gate();
  s.fixture.delayTools(async()=>{listed.open();await release.wait();});
  const sending=s.raw(addPath,request);
  try {
    await listed.wait();
    await s.call('/harness/profiles/docs',{expectedRevision:1,profile:{name:'Changed',policy:'strict',allowedTools:['read'],resources:[],startupCommands:[]}},'PUT');
  } finally {release.open();}
  expect(await sending).toMatchObject({status:409,body:{error:{code:'REVISION_CONFLICT'}}});
  expect((await s.call('/harness/projects/default/tools')).revision).toBe(1);
  expect((await s.call('/harness/defaults/project/default')).revision).toBe(0);
},60000);

it('one-flow coalesces duplicate commands and replays a lost reply without rediscovering or rebinding',async()=>{
  const s=await setup(['researcher'],'personal'),base=addInput(s,'replay_add');
  const command=await prepareAdd(s,base);let listed=0;s.fixture.delayTools(async()=>{listed++;});
  const [first,duplicate]=await Promise.all([s.call(addPath,command),s.call(addPath,command)]);
  expect(duplicate).toEqual(first);expect(await s.call(addPath,command)).toEqual(first);
  expect(listed).toBe(1);
  expect((await s.call('/harness/projects/default/tools')).revision).toBe(2);
  expect((await s.call('/harness/defaults/project/default')).revision).toBe(1);
  expect((await s.raw(addPath,{...command,roles:[]})).status).toBe(409);
});

it('one-flow upgrades only the explicitly selected strict role; another team with the same role ID stays strict',async()=>{
  const s=await setup(['researcher'],'personal');
  await s.call('/harness/profiles/shared_strict',{expectedRevision:0,profile:{name:'Strict',policy:'strict',resources:[],allowedTools:['read','write_artifact','submit_result'],startupCommands:[]}},'PUT');
  const save=async(id:string)=>{const d=linearCorral(['researcher'],id);d.roles[0]!.harness={profileId:'shared_strict',revision:1};return (await s.call('/corrals',{definition:d})).record.corralId as string;};
  const a=await save('selected_team'),b=await save('other_team');
  const req=addInput(s,'strict_add');req.roles[0]!.target.corralId=a;
  const no=await s.call(addPath,await prepareAdd(s,req));
  expect(no).toMatchObject({state:'saved',reason:'no_eligible_role',roles:[{policyBefore:'strict',policyAfter:'strict',grantedTools:[]}]});
  const next={...req,commandId:'selected_native',roles:[{...req.roles[0]!,allowTrustedNative:true}]};
  const receipt=await s.call(addPath,await prepareAdd(s,next));
  expect(receipt).toMatchObject({state:'usable',roles:[{policyBefore:'strict',policyAfter:'trusted-native'}]});
  const run=async(corralId:string)=>{const {runId}=await s.call('/runs',{schemaVersion:'0.1',commandId:'policy_'+corralId,corralId,definitionRevision:1,sessionId:s.sessionId,mode:'mock'});return s.server.coordinator.getRunSnapshot(runId)!.harnesses!.researcher!;};
  expect((await run(b)).policy).toBe('strict');
  expect((await run(a)).policy).toBe('trusted-native');
  expect((await s.call('/harness/profiles/shared_strict/1')).policy).toBe('strict');
});

it('one-flow preserves the policy of an active Run and binds the new policy for its successor',async()=>{
  const s=await setup(['researcher'],'personal');
  const gate=s.fixture.holdNextCall();
  s.fake.answerWith('Wait.',{mcpCall:{name:s.echo,args:{}}});
  const old=await s.start('frozen_before_add');
  try {
    await vi.waitFor(()=>expect(s.fixture.mcpCalls).toBe(1),{timeout:30000});
    const before=s.server.coordinator.getRunSnapshot(old.runId)!.harnesses!.researcher;
    const receipt=await s.call(addPath,await prepareAdd(s,addInput(s,'while_active')));
    expect(s.server.coordinator.getRunSnapshot(old.runId)!.harnesses!.researcher).toEqual(before);
    gate.release.open();
    await old.settled();
    s.fake.answerWith('Next.',{mcpCall:{name:`mcp__${receipt.serverId}__echo`,args:{}}});
    const next=await s.start('frozen_after_add');
    expect((await next.settled()).status).toBe('succeeded');
    expect(s.server.coordinator.getRunSnapshot(next.runId)!.harnesses!.researcher!.allowedTools).toContain(`mcp__${receipt.serverId}__echo`);
  } finally {gate.release.open();}
},120000);

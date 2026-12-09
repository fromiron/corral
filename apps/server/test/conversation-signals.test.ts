import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeClock, Gate, linearCorral, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { afterEach, expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const token = 'conversation-signals-fixture-0123456789';
const secretBody = 'Private request contents /private/owner/file.md';

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'corral-read-notify-'));
  const clock = new FakeClock(), ids = new SequentialIdFactory(), gate = new Gate();
  const agents = new ScriptedAgentAdapter({ turns: 1, collaborate: false,
    script: async (input) => {
      if (input.inputs.some((i) => i.text.startsWith('failure'))) return { outcome: 'failed', error: secretBody };
      if (input.inputs.some((i) => i.text.startsWith('hold'))) await gate.wait();
      return null;
    } });
  const boot = () => startCorralServer({ workspace: root, worktreeRoot: join(root,'copies'), bootstrapToken: token, clock, ids, agents, port: 0 });
  let server = await boot();
  const login = () => fetch(server.url + '/api/v1/session', { method: 'POST',
    headers: { origin: server.url, 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
  let access = await login();
  cleanup.push(async () => { gate.open(); await server.close(); rmSync(root, {recursive:true,force:true}); });
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const res = await fetch(server.url + '/api/v1' + path, { method, headers: {
      origin: server.url, 'content-type': 'application/json', cookie: access.headers.get('set-cookie')!.split(';')[0]!,
      'x-corral-csrf': access.headers.get('x-corral-csrf')!,
    }, ...(body === undefined ? {} : {body: JSON.stringify(body)}) });
    return { status:res.status, body:await res.json() };
  };
  const ok = async (path: string, method = 'GET', body?: unknown) => {
    const result = await call(path,method,body);
    expect(result.status,JSON.stringify(result.body)).toBeGreaterThanOrEqual(200);
    expect(result.status,JSON.stringify(result.body)).toBeLessThan(300);
    return result.body;
  };
  const session = async (title: string):Promise<string> => (await ok('/sessions','POST',{ projectId:'default',title })).session.sessionId;
  const run = async (sessionId:string, request:string, wait:true | 'hold' | 'approval' = true) => {
    const definition = linearCorral(['writer']);
    definition.input.brief = request + ' ' + secretBody;
    if (wait === 'approval') definition.nodes.at(-1)!.requireApproval = true;
    const result = await server.coordinator.startRun({schemaVersion:'0.1', commandId: 'cmd_'+ids.next('event'),mode:'mock',sessionId,definition});
    assert(result.runId);
    const runId = result.runId;
    await vi.waitFor(() => {
      const p = server.coordinator.getSnapshot(runId).projection;
      if (wait === 'approval') expect(Object.values(p.approvals).some((a) => a.status === 'pending')).toBe(true);
      else if (wait === 'hold') expect(gate.waiting).toBeGreaterThan(0);
      else expect(['succeeded','failed']).toContain(p.status);
    },{timeout:10000});
    return runId;
  };
  const rows = () => ok('/sessions?projectId=default') as Promise<{sessionId:string;readState: {unread:boolean; seenRunId:string|null; latestRunId:string|null}}[]>;
  const read = async (id:string) => (await rows()).find((s)=>s.sessionId===id)!.readState;
  const opened = (id:string, throughRunId:string|null) => ok('/sessions/'+id+'/opened','POST',{throughRunId});
  return { ok,call,run,session,opened,read,gate, get server(){return server;},async reopen(){await server.close();server=await boot();access=await login();} };
}

it('keeps a first unseen finish across restart and background reads, and acknowledges only the opened conversation and observed Run', async () => {
  const s=await fixture(), a=await s.session('A'), b=await s.session('B');
  const runA=await s.run(a,'success'), runB=await s.run(b,'failure');
  await s.reopen();
  await s.ok('/sessions/'+a+'/runs/'+runA+'/result-bundle');
  await s.ok('/projects/default/inbox');
  await s.ok('/sessions/'+a);
  expect(await s.read(a)).toMatchObject({unread:true,latestRunId:runA,seenRunId:null});
  expect(await s.read(b)).toMatchObject({unread:true,latestRunId:runB});
  await s.opened(a,runA);
  expect(await s.read(a)).toMatchObject({unread:false,seenRunId:runA});
  expect((await s.read(b)).unread).toBe(true);
  expect((await s.call('/sessions/'+b+'/opened','POST',{throughRunId:runA})).status).toBe(404);
  const next=await s.run(a,'next');
  await s.opened(a,runA);
  expect(await s.read(a)).toMatchObject({unread:true,latestRunId:next,seenRunId:runA});
  await s.opened(a,next); await s.opened(a,runA);
  await s.reopen();
  expect(await s.read(a)).toMatchObject({unread:false,seenRunId:next});
});

it('undoes a manual settle to its exact previous state and rejects undo after another revision or server restart',async()=>{
 const s=await fixture(), id=await s.session('Settle');
 const path='/sessions/'+id, snapshot=()=>s.ok(path);
 const settle=async(value:boolean)=>s.ok(path+'/triage','PATCH',{settled:value,expectedRevision:(await snapshot()).revision});
 const undo=(revision:number)=>s.call(path+'/triage/undo','POST',{expectedRevision:revision});
 const first=await settle(true);
 expect(first.undoRevision).toBe((await snapshot()).revision);
 expect((await undo(first.undoRevision)).body).toMatchObject({triage:null});
 expect((await snapshot()).triage).toBeUndefined();
 await settle(true); await settle(false);
 const prior=(await snapshot()).triage;
 const again=await settle(true);
 expect((await undo(again.undoRevision)).body.triage).toEqual(prior);
 expect((await snapshot()).triage).toEqual(prior);
 const stale=await settle(true);
 await s.ok(path,'PATCH',{title:'Renamed',expectedRevision:stale.undoRevision});
 expect((await undo(stale.undoRevision)).body.error.code).toBe('REVISION_CONFLICT');
 await settle(false);
 const beforeRestart=await settle(true);
 await s.reopen();
 expect((await undo(beforeRestart.undoRevision)).body.error.code).toBe('REVISION_CONFLICT');
 expect((await snapshot()).triage.settled).toBe(true);
});

it('gives web and desktop one private fact per success or failure and suppresses initial, disabled and repeated notifications',async()=>{
 const s=await fixture(), id=await s.session(secretBody);
 const path='/settings/run-notifications', feed='/notifications/run-completions';
 const setting=await s.ok(path); expect(setting).toEqual({mode:'off',revision:0});
 const initial=await s.ok(feed);
 await s.run(id,'finished while off');
 expect((await s.ok(feed+'?after='+initial.cursor)).facts).toEqual([]);
 const active=await s.ok(path,'PUT',{mode:'notifications-and-sound',expectedRevision:0});
 expect(active.revision).toBe(1);
 expect((await s.call(path,'PUT',{mode:'sound',expectedRevision:0})).body.error.code).toBe('REVISION_CONFLICT');
 const success=await s.run(id,'success'), failed=await s.run(id,'failure');
 const page=await s.ok(feed+'?after='+initial.cursor);
 expect(page).toEqual({cursor:expect.any(Number),mode:'notifications-and-sound',facts:[
   {sessionId:id,runId:success,outcome:'succeeded'},{sessionId:id,runId:failed,outcome:'failed'}
 ]});
 expect(JSON.stringify(page)).not.toContain(secretBody);
 expect((await s.ok(feed+'?after='+page.cursor)).facts).toEqual([]);
 expect((await s.ok(feed)).facts).toEqual([]);
 const inbox=await s.ok('/projects/default/inbox');
 expect(inbox.some((i:{runId:string})=>[success,failed].includes(i.runId))).toBe(false);
 await s.reopen();
 expect(await s.ok(path)).toEqual(active);
});

it('keeps a waiting approval in needs-you while completion notifications are off and excludes cancellation from unread and notification facts',async()=>{
 const s=await fixture(), id=await s.session('Waiting');
 const run=await s.run(id,'wait for person','approval');
 expect(await s.ok('/projects/default/inbox')).toEqual(expect.arrayContaining([expect.objectContaining({kind:'decision',sessionId:id,runId:run})]));
 const mode=await s.ok('/settings/run-notifications'); expect(mode.mode).toBe('off');
 await s.ok('/settings/run-notifications','PUT',{mode:'sound',expectedRevision:0});
 const baseline=await s.ok('/notifications/run-completions');
 const receipt=s.server.coordinator.submit({schemaVersion:'0.1',runId:run,commandId:'stop_waiting',type:'cancel',payload:{scope:{kind:'run'},reason:'fixture'}});
 expect(receipt.status).toBe('applied');
 await vi.waitFor(()=>expect(s.server.coordinator.getSnapshot(run).projection.status).toBe('cancelled'));
 expect((await s.read(id)).unread).toBe(false);
 expect((await s.ok('/notifications/run-completions?after='+baseline.cursor)).facts).toEqual([]);
});

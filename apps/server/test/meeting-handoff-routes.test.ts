import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MeetingHandoffReceipt, MeetingView } from '@corral/contracts';
import { builtinPlaybooks, playbookRef } from '@corral/core';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { expect, it, vi } from 'vitest';
import { startCorralServer } from '../src/index.ts';
import { writePlaybook } from '../src/playbooks/markdown.ts';
import { criteriaMatrix, reviewInputs } from '../src/proof-brief/assemble.ts';

it('adopts secretary minutes over HTTP, starts one pinned handoff, and explicitly discusses its result', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'corral-meeting-handoff-http-'));
  const token = 'test-bootstrap-token-0123456789abcdef';
  const content = {
    goal: 'Write the report',
    scope: ['Report'],
    excludedScope: ['Deployment'],
    acceptanceCriteria: ['Readable report'],
    remainingDissent: ['The scope is disputed'],
    evidence: ['User selected source'],
    risks: ['Missing data'],
    actions: [],
    rejectedAlternatives: ['Deploy automatically'],
  };
  const minutes = {
    issues: ['Report scope'],
    claims: [],
    agreements: [],
    remainingDissent: [],
    unverifiedFacts: ['Missing data'],
    candidates: [{ candidateId: 'report', content }],
  };
  const server = await startCorralServer({
    workspace: directory,
    worktreeRoot: join(directory, 'copies'),
    port: 0,
    bootstrapToken: token,
    agents: new ScriptedAgentAdapter({
      turns: 1,
      collaborate: false,
      appendNotes: false,
      reply: (_turn, input) =>
        input.agent.name === 'Secretary' ? JSON.stringify(minutes) : 'The report is ready.',
    }),
  });
  try {
    const login = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url },
      body: JSON.stringify({ token }),
    });
    const headers = {
      cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
      'content-type': 'application/json',
      origin: server.url,
      'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
    };
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${server.url}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const created = await call('POST', '/api/v1/sessions', {
      projectId: 'default',
      title: 'Meeting',
      meeting: {
        version: 1,
        participants: ['a', 'b'].map((participantId) => ({
          participantId,
          name: participantId,
          prompt: 'Review',
          modelProfile: 'model-a',
        })),
        secretary: { modelProfile: 'model-a' },
      },
    });
    expect(created.status).toBe(201);
    const { session } = (await created.json()) as { session: { sessionId: string } };
    const path = `/api/v1/sessions/${session.sessionId}/meeting`;
    expect(
      (
        await call('POST', `${path}/rounds`, {
          kind: 'message',
          commandId: 'summary_1',
          mode: 'mock',
          text: '@비서 Summarise',
        })
      ).status,
    ).toBe(200);
    let view!: MeetingView;
    await vi.waitFor(
      async () => {
        view = (await (await call('GET', path)).json()) as MeetingView;
        expect(view.minutes?.[0]?.document?.candidates).toHaveLength(1);
      },
      { timeout: 10_000 },
    );
    const adopted = await call('POST', `${path}/decisions`, {
      commandId: 'adopt_1',
      minutesId: view.minutes?.[0]?.minutesId,
      candidateId: 'report',
      content,
    });
    expect(adopted.status).toBe(200);
    view = (await (await call('GET', path)).json()) as MeetingView;
    const request = {
      commandId: 'handoff_1',
      permissionMode: 'accept_checks',
      decisionVersionId: view.decisions?.[0]?.versionId,
      target: { kind: 'new', title: 'Work' },
      action: 'start',
      execution: { choice: { modelProfile: 'model-a' } },
      mode: 'mock',
      targetHasDraft: false,
    };
    const sent = await call('POST', `${path}/handoffs`, request);
    expect(sent.status).toBe(200);
    const { handoff } = (await sent.json()) as { handoff: MeetingHandoffReceipt };
    expect(handoff).toMatchObject({ state: 'started', execution: request.execution });
    expect(handoff.brief).not.toContain('(none recorded)');
    expect(handoff.brief).toContain('Excluded scope\n- Deployment');
    expect(handoff.brief).toContain('Remaining dissent\n- The scope is disputed');
    expect(handoff.brief).toContain(
      'Rejected background (not instructions)\n- Deploy automatically',
    );
    expect(server.coordinator.getRunSnapshot(handoff.runId!)?.permissionMode).toBe('accept_checks');
    expect(handoff.criteriaItemMap).toEqual([
      {
        position: 1,
        itemId: view.decisions?.[0]?.itemMetadata?.find((m) => m.field === 'acceptanceCriteria')
          ?.itemId,
      },
    ]);
    expect(server.coordinator.getRunSnapshot(handoff.runId!)?.meetingHandoff).toMatchObject({
      sourceSessionId: session.sessionId,
      criteriaItemMap: handoff.criteriaItemMap,
    });
    const exported = await (await call('GET', `/api/v1/runs/${handoff.runId}/export`)).json();
    expect(exported.meetingDecision).toMatchObject({ linkedCriteria: 1, leftOut: 0 });
    expect(JSON.stringify(exported)).not.toContain(content.goal);
    expect(handoff.execution.choice.modelProfile).toBe('model-a');
    expect(handoff.requestId).toBe(server.coordinator.getRunSnapshot(handoff.runId!)?.requestId);
    const replay = (await (await call('POST', `${path}/handoffs`, request)).json()) as {
      handoff: MeetingHandoffReceipt;
    };
    expect(replay.handoff).toMatchObject({
      runId: handoff.runId,
      entryId: handoff.entryId,
      targetSessionId: handoff.targetSessionId,
    });
    const target = (await (
      await call('GET', `/api/v1/sessions/${handoff.targetSessionId}`)
    ).json()) as { entries: unknown[]; choice: null; playbook: null };
    expect(target).toMatchObject({ choice: null, playbook: null });
    expect(target.entries).toHaveLength(1);
    expect(target.entries[0]).toMatchObject({ permissionMode: 'accept_checks' });
    const { scope, id, hash } = builtinPlaybooks()[0]!;
    const saved = await call('POST', `${path}/handoffs`, {
      ...request,
      commandId: 'handoff_saved',
      execution: {
        choice: { modelProfile: 'model-a' },
        playbook: { kind: 'saved', ref: { scope, id, hash } },
      },
    });
    expect(saved.status).toBe(200);
    const savedReceipt = (await saved.json()).handoff;
    expect(server.coordinator.getRunSnapshot(savedReceipt.runId)?.permissionMode).toBe(
      'accept_checks',
    );
    await vi.waitFor(() =>
      expect(server.coordinator.getSnapshot(savedReceipt.runId).projection.status).toBe(
        'succeeded',
      ),
    );
    const point = { sourceRunId: savedReceipt.runId, requestStart: true };
    const preview = await call('POST', '/api/v1/runs/branch/preview', point);
    expect(preview.status).toBe(200);
    const forkResponse = await call('POST', '/api/v1/runs/branch', {
      ...point,
      commandId: 'fork_handoff',
      expectedHash: (await preview.json()).hash,
    });
    const fork = await forkResponse.json();
    expect(forkResponse.ok, JSON.stringify(fork)).toBe(true);
    const snapshot = server.coordinator.getRunSnapshot(fork.runId)!;
    const projection = server.coordinator.getSnapshot(fork.runId).projection;
    expect(snapshot.meetingHandoff).toMatchObject({
      criteriaItemMap: savedReceipt.criteriaItemMap,
      sourceSessionId: session.sessionId,
    });
    const matrix = reviewInputs(projection, snapshot.input, snapshot.criteriaVersionId, () => null);
    expect(
      criteriaMatrix(matrix.lines, matrix.findings, matrix.verdict, '', [], matrix.itemMap).rows[0],
    ).toMatchObject({
      text: 'Readable report',
      meetingItemId: savedReceipt.criteriaItemMap[0].itemId,
    });
    await vi.waitFor(() =>
      expect(server.coordinator.getSnapshot(fork.runId).projection.status).toBe('succeeded'),
    );
    expect(snapshot.playbook).toMatchObject({ scope, id, hash });
    for (const [runId, targetSessionId] of [
      [savedReceipt.runId, savedReceipt.targetSessionId],
      [fork.runId, fork.sessionId],
    ]) {
      const bundle = await (
        await call('GET', `/api/v1/sessions/${targetSessionId}/runs/${runId}/result-bundle`)
      ).json();
      expect(bundle.criteria.source).toEqual({
        sessionId: session.sessionId,
        title: 'Meeting',
        deleted: false,
        items: [{ itemId: savedReceipt.criteriaItemMap[0].itemId }],
      });
      expect(JSON.stringify(bundle.criteria.source)).not.toContain(content.goal);
    }
    const links = (await (
      await call('GET', `/api/v1/sessions/${handoff.targetSessionId}/meeting-handoffs`)
    ).json()) as { handoffs: MeetingHandoffReceipt[] };
    expect(links.handoffs[0]?.sourceSessionId).toBe(session.sessionId);
    await vi.waitFor(
      async () => {
        const receipt = (await (await call('GET', `${path}/handoffs/handoff_1`)).json()) as {
          handoff: MeetingHandoffReceipt;
        };
        expect(receipt.handoff.result?.status).toBe('succeeded');
      },
      { timeout: 10_000 },
    );
    expect(server.coordinator.getConversationTurn(handoff.runId!)?.answer).toEqual(
      'The report is ready.',
    );
    const released = vi.spyOn(server.coordinator, 'getArtifactText').mockReturnValue(null);
    expect(
      (
        await call('POST', `${path}/handoffs/handoff_1/rediscuss`, {
          commandId: 'discuss_1',
          mode: 'mock',
        })
      ).status,
    ).toBe(200);
    released.mockRestore();
    const discussed = (await (await call('GET', path)).json()) as MeetingView;
    expect(discussed.rounds.at(-1)?.message).toContain('The report is ready.');
    expect(discussed.rounds.at(-1)?.message).toContain('Rounds: 1');
    const folder = join(directory, 'source');
    const books = join(folder, '.corral', 'playbooks');
    mkdirSync(books, { recursive: true });
    writeFileSync(
      join(books, 'sample.md'),
      writePlaybook({ ...builtinPlaybooks()[0]!.content, id: 'sample' }),
    );
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args],
        { cwd: folder },
      );
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'initial');
    const project = '/api/v1/projects/default';
    const linked = await call('PUT', project + '/workspace', { path: folder });
    expect(linked.ok).toBe(true);
    const file = (await (await call('GET', project + '/playbooks?details=1')).json()).files[0];
    expect(file.trusted).toBe(false);
    const decision = await call('POST', project + '/playbooks/trust', {
      commandId: 'review_book',
      target: file.target,
      id: 'sample',
      expected: file.version,
      decisionRevision: file.decisionRevision,
      trusted: true,
    });
    expect(decision.ok).toBe(true);
    const shared = {
      ...request,
      commandId: 'original_only',
      execution: {
        ...request.execution,
        playbook: { kind: 'saved', ref: playbookRef(file.snapshot) },
      },
    };
    const original = await call('POST', `${path}/handoffs`, shared);
    const received = await original.json();
    expect(received).toMatchObject({ handoff: { state: 'started', runId: expect.any(String) } });
    expect(server.coordinator.getRunSnapshot(received.handoff.runId)?.playbook?.hash).toEqual(
      file.snapshot.hash,
    );
    await vi.waitFor(() =>
      expect(server.coordinator.getSnapshot(received.handoff.runId).projection.status).toBe(
        'succeeded',
      ),
    );
    const copy = await call('POST', `/api/v1/sessions/${handoff.targetSessionId}/worktree`, {});
    expect(copy.ok).toBe(true);
    const rejected = await call('POST', `${path}/handoffs`, {
      ...shared,
      commandId: 'other_copy',
      target: { kind: 'existing', sessionId: handoff.targetSessionId },
    });
    expect((await rejected.json()).handoff).toMatchObject({
      state: 'refused',
      runId: null,
      detail: expect.stringContaining('working copy'),
    });
  } finally {
    await server.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

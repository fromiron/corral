import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUILTIN_PLAYBOOKS,
  Identifier,
  type ModelAttemptPage,
  ReasoningLevel,
  type RunEvent,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import {
  InProcessTransport,
  openRunArchive,
  type StartRunResult,
  waitForProjection,
} from '@corral/core';
import {
  type CorralServer,
  createLiveModels,
  type ModelProfileView,
  startCorralServer,
} from '@corral/server';
import { describe, expect, it } from 'vitest';
import { candidateHash, ROOT } from '../../tools/release/candidate.ts';

const enabled = process.env.CORRAL_PLAYBOOK_LIVE === '1';
const REQUEST_CAP = 36;
const ATTEMPT_TIMEOUT_MS = 360_000;

describe.skipIf(!enabled)('playbook live regression', () => {
  it('writes with one agent and reopens the pinned playbook in private history', async () => {
    const candidate = candidateHash();
    const startedAt = new Date().toISOString();
    const profile = Identifier.parse(process.env.CORRAL_PLAYBOOK_PROFILE ?? 'model-b');
    const level = ReasoningLevel.parse(process.env.CORRAL_PLAYBOOK_REASONING ?? 'low');
    const marker = `PLAYBOOK_REQUIREMENT_${randomUUID().replaceAll('-', '')}`;
    const directory = mkdtempSync(join(tmpdir(), 'corral-playbook-live-'));
    let server: CorralServer | undefined;
    let runId: string | null = null;
    let calls = 0;
    let stage = 'setup';
    let passed = false;
    let stopEvents = () => {};
    const events: RunEvent[] = [];
    const mainInputs: boolean[] = [];
    const observations: Record<string, unknown> = {};
    const deadline = new AbortController();
    const diagnostics = () => {
      if (!server || !runId) return { runStarted: false, phase: stage };
      const projection = server.coordinator.getSnapshot(runId).projection;
      const now = Date.now();
      const prepared = events.filter((event) => event.type === 'model.request_prepared');
      const finished = events.filter((event) => event.type === 'model.finished');
      const payloads = events.filter((event) => event.type === 'model.payload_recorded');
      return {
        runStarted: true,
        phase: stage,
        status: projection.status,
        statusReason: projection.statusReason,
        elapsedMs: now - Date.parse(startedAt),
        requestId: projection.requestId,
        round: projection.round,
        playbook: projection.playbook,
        preparedRequests: prepared.length,
        finishedRequests: finished.length,
        providerPayloads: payloads.length,
        executions: Object.values(projection.executions).map((execution) => ({
          purpose: execution.purpose,
          status: execution.status,
          activity: execution.activity,
          waitingKind: execution.waitingOn?.kind ?? null,
          hasError: execution.error !== null,
        })),
        approvals: Object.values(projection.approvals).map(({ kind, status }) => ({
          kind,
          status,
        })),
        requests: prepared.map((event) => {
          const done = finished.find(
            (value) => value.payload.modelCallId === event.payload.modelCallId,
          );
          return {
            purpose: projection.executions[event.payload.executionId]?.purpose ?? null,
            preparedAt: event.recordedAt,
            finishedAt: done?.recordedAt ?? null,
            durationMs: (done ? Date.parse(done.recordedAt) : now) - Date.parse(event.recordedAt),
            finished: done !== undefined,
            reasoning: event.payload.reasoning?.resolved ?? null,
            usage: done?.payload.normalizedUsage ?? null,
            certainty: done?.payload.certainty ?? null,
          };
        }),
      };
    };
    const cancelRun = () => {
      if (!server || !runId) return;
      server.coordinator.submit({
        schemaVersion: '0.1',
        commandId: `cmd_stop_${randomUUID()}`,
        runId,
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason: 'playbook live test ended' },
      });
    };
    const timer = setTimeout(() => {
      observations.beforeDeadlineCancellation = diagnostics();
      deadline.abort();
      cancelRun();
    }, ATTEMPT_TIMEOUT_MS);
    const admitRequest = () => {
      if (deadline.signal.aborted || calls >= REQUEST_CAP)
        throw new Error('playbook live request or time limit reached');
      calls += 1;
    };
    try {
      const live = createLiveModels();
      const stream = live.models.streamSimple.bind(live.models);
      live.models.streamSimple = (model, context, options) => {
        admitRequest();
        return stream(model, context, options);
      };
      const realAgents = live.agents;
      live.agents = (...args) => {
        const real = realAgents(...args);
        return {
          start(input, host) {
            if (input.purpose === 'main')
              mainInputs.push(
                input.inputs.some(
                  (value) => value.name === 'playbook' && value.text.includes(marker),
                ),
              );
            return real.start(input, host);
          },
        };
      };
      mkdirSync(join(directory, '.corral-state'));
      writeFileSync(
        join(directory, '.corral-state', 'config.json'),
        JSON.stringify({ schemaVersion: '0.1' }),
      );
      server = await startCorralServer({
        workspace: directory,
        port: 0,
        live,
        // A live request must never use a simulated adapter, even after an error.
        agents: {
          start: async () => {
            throw new Error('unexpected simulated execution');
          },
        },
        worktreeRoot: join(directory, 'worktrees'),
        bootstrapToken: randomUUID(),
      });
      const token = new URL(server.bootstrapUrl).hash.replace('#bootstrap=', '');
      const login = await fetch(`${server.url}/api/v1/session`, {
        method: 'POST',
        signal: deadline.signal,
        headers: { 'content-type': 'application/json', origin: server.url },
        body: JSON.stringify({ token }),
      });
      expect(login.status).toBe(204);
      const headers = {
        'content-type': 'application/json',
        origin: server.url,
        cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
        'x-corral-csrf': login.headers.get('x-corral-csrf') ?? '',
      };
      const api = (path: string, body?: unknown) =>
        fetch(`${server?.url}/api/v1${path}`, {
          headers,
          signal: deadline.signal,
          ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
        });
      stage = 'OAuth profile preflight';
      const profileResponse = await api('/model-profiles');
      expect(profileResponse.status).toBe(200);
      const profiles: ModelProfileView[] = await profileResponse.json();
      const selected = profiles.find((value) => value.profileId === profile);
      expect(selected?.available).toBe(true);
      expect(selected?.method).toBe('oauth');
      expect(selected?.reasoningCapabilities.levels.includes(level)).toBe(true);
      observations.model = selected?.modelId;
      observations.provider = selected?.provider;
      const created = await api('/sessions', {
        projectId: 'default',
        title: 'Playbook live check',
      });
      expect(created.status).toBe(201);
      const session: { session: { sessionId: string } } = await created.json();
      const sessionId = Identifier.parse(session.session.sessionId);

      stage = 'single agent with a playbook';
      const startAt = Date.now();
      const content = {
        ...BUILTIN_PLAYBOOKS[0]!,
        id: 'release-note',
        name: 'Release note',
        instructions: `Use two short paragraphs, fewer than 90 words. Name the supplied brief as the source and include the exact identifier ${marker}.`,
      };
      const request = {
        schemaVersion: '0.1',
        commandId: `cmd_playbook_live_${randomUUID()}`,
        sessionId,
        mode: 'live',
        choice: { modelProfile: profile, reasoning: { mode: 'fixed', level } },
        brief:
          'Write a concise release note. Fictional Tool 0.1 adds saved drafts and fixes a spelling mistake.',
        playbook: { kind: 'draft', content },
      };
      const ready = await api('/runs/prepare', request);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toMatchObject({ ready: true });
      expect(calls).toBe(0);
      const response = await api('/runs', request);
      expect(response.status).toBe(201);
      const started: StartRunResult = await response.json();
      runId = Identifier.parse(started.runId);
      observations.responseDurationMs = Date.now() - startAt;
      stopEvents = server.coordinator.subscribe(runId, 0, (event) => events.push(event));
      const final = await waitForProjection(
        new InProcessTransport(server.coordinator),
        runId,
        (p) => TERMINAL_RUN_STATUSES.has(p.status) || p.status === 'awaiting_user',
      );
      observations.status = final.status;
      stage = 'playbook delivery and final answer';
      expect(final.status).toBe('succeeded');
      expect(final.requestId).toBe(started.requestId);
      expect(final.round).toBe(1);
      expect(Object.values(final.executions).map((execution) => execution.purpose)).toEqual([
        'main',
      ]);
      expect(mainInputs).toEqual([true]);
      const outputId = final.output?.artifactVersionIds[0];
      expect(outputId).toBeDefined();
      expect(server.coordinator.getArtifactText(runId, outputId ?? '')?.includes(marker)).toBe(
        true,
      );

      stage = 'reported usage and reasoning wire';
      const finished = events.flatMap((e) => (e.type === 'model.finished' ? [e.payload] : []));
      const prepared = events.flatMap((e) =>
        e.type === 'model.request_prepared' ? [e.payload] : [],
      );
      const payloads = events.flatMap((e) =>
        e.type === 'model.payload_recorded' ? [e.payload] : [],
      );
      const history = await api(`/model-attempts?sessionId=${sessionId}&limit=${REQUEST_CAP}`);
      expect(history.status).toBe(200);
      const attempts: ModelAttemptPage = await history.json();
      expect(attempts.nextCursor).toBeNull();
      expect(attempts.items.length).toBeGreaterThan(0);
      expect(
        attempts.items.every(
          (attempt) =>
            attempt.intent.owner.kind === 'execution' && attempt.intent.owner.runId === runId,
        ),
      ).toBe(true);
      expect(calls).toBeLessThanOrEqual(REQUEST_CAP);
      expect(finished.length).toBeGreaterThan(0);
      expect(finished.every((value) => value.certainty === 'reported')).toBe(true);
      expect(finished.every((value) => value.normalizedUsage.outputTokens !== null)).toBe(true);
      expect(prepared.every((value) => value.reasoning?.resolved === level)).toBe(true);
      expect(payloads.length).toBe(prepared.length);
      expect(
        payloads.every(
          (value) => value.reasoning?.kind === 'effort' && value.reasoning.value === level,
        ),
      ).toBe(true);
      const snapshot = server.coordinator.getRunSnapshot(runId);
      expect(snapshot?.main).toMatchObject(request.choice);
      expect(snapshot?.playbook?.content).toEqual(content);
      observations.usage = finished.map((value) => ({
        ...value.normalizedUsage,
        certainty: value.certainty,
      }));
      observations.payloads = payloads.length;

      stage = 'private history export and reopen';
      const exportedResponse = await api(`/runs/${runId}/export`, { privateTranscript: true });
      expect(exportedResponse.status).toBe(200);
      const exported: unknown = await exportedResponse.json();
      const opened = openRunArchive(exported);
      expect(opened.visibility).toBe('private');
      if (opened.visibility !== 'private') throw new Error('private archive expected');
      expect(opened.projection.status).toBe('succeeded');
      expect(opened.snapshot.playbook).toEqual(snapshot?.playbook);
      expect(opened.artifacts[outputId ?? '']?.includes(marker)).toBe(true);
      const reopenedResponse = await api('/history/import', exported);
      expect(reopenedResponse.status).toBe(200);
      const reopened: { projection: { status: string } } = await reopenedResponse.json();
      expect(reopened.projection.status).toBe('succeeded');
      observations.privateHistoryReopened = true;
      stage = 'candidate identity';
      expect(candidateHash()).toBe(candidate);
      passed = true;
    } catch {
      // Provider exceptions and assertion values can include request bodies or local paths.
      throw new Error(
        `Playbook live regression failed at ${stage}; inspect the metadata-only result.`,
      );
    } finally {
      clearTimeout(timer);
      observations.finalSnapshot = diagnostics();
      deadline.abort();
      cancelRun();
      stopEvents();
      await server?.close();
      rmSync(directory, { recursive: true, force: true });
      const resultDirectory = join(ROOT, 'test-results', 'live');
      mkdirSync(resultDirectory, { recursive: true });
      writeFileSync(
        join(resultDirectory, 'playbook.json'),
        `${JSON.stringify(
          {
            candidateHash: candidate,
            startedAt,
            completedAt: new Date().toISOString(),
            passed,
            stage,
            profile,
            reasoning: level,
            providerDispatches: calls,
            receivedPlaybook: mainInputs.length > 0 && mainInputs.every(Boolean),
            limits: {
              providerDispatches: REQUEST_CAP,
              attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
              oauthProviderOutputTokenCapGuaranteed: false,
              unobservedReasoningGenerationCapGuaranteed: false,
            },
            ...observations,
          },
          null,
          2,
        )}\n`,
      );
    }
  }, 420_000);
});

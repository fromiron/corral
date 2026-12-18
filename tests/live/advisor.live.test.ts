import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TERMINAL_RUN_STATUSES } from '@corral/contracts';
import {
  InProcessTransport,
  parseWorkspaceConfig,
  usageTotals,
  waitForProjection,
} from '@corral/core';
import { createLiveModels, startCorralServer } from '@corral/server';
import { agentConfig, runRequest } from '@corral/testkit';
import { expect, it } from 'vitest';
import { ROOT } from '../../tools/release/candidate.ts';

// Manual provider run. Credentials stay in the application's store. The temporary workspace
// contains a synthetic writing task and explicitly selected model profiles only.
const mode = process.env.CORRAL_ADVISOR_LIVE;
const waitForAdvice = mode === 'delivery';
it.skipIf(mode !== '1' && !waitForAdvice)(
  'an optional advisor offers feedback on the main reply and records delivery',
  async () => {
    const workerId = process.env.CORRAL_WORKER_PROFILE ?? 'deepseek-hive';
    const advisorId = process.env.CORRAL_ADVISOR_PROFILE ?? 'zai-org-glm-5.3-flash';
    const configPath = process.env.CORRAL_LIVE_CONFIG ?? join(ROOT, '.corral-state/config.json');
    const parsed = parseWorkspaceConfig(JSON.parse(readFileSync(configPath, 'utf8')));
    if (!parsed.ok) throw new Error('Invalid model configuration');
    const profiles = [workerId, advisorId].map((id) => {
      const profile = parsed.config.modelProfiles?.find((row) => row.id === id);
      if (!profile) throw new Error(`Missing live profile: ${id}`);
      return profile;
    });
    const directory = mkdtempSync(join(tmpdir(), 'corral-advisor-'));
    mkdirSync(join(directory, '.corral-state'));
    writeFileSync(
      join(directory, '.corral-state/config.json'),
      JSON.stringify({
        schemaVersion: '0.1',
        modelProfiles: [...new Set(profiles)],
        modelProviders: parsed.config.modelProviders?.filter((row) =>
          profiles.some((profile) => profile.provider === row.id),
        ),
      }),
    );
    let server: Awaited<ReturnType<typeof startCorralServer>> | undefined;
    let runId: string | null = null;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      if (!server || !runId) return;
      if (!TERMINAL_RUN_STATUSES.has(server.coordinator.getSnapshot(runId).projection.status))
        server.coordinator.submit({
          schemaVersion: '0.1',
          commandId: `stop_${randomUUID()}`,
          runId,
          type: 'cancel',
          payload: { scope: { kind: 'run' }, reason: 'Manual provider check closed' },
        });
    };
    try {
      const live = createLiveModels();
      const realAgents = live.agents;
      if (waitForAdvice) {
        // Gate the main agent's next actual model request until the Coordinator admits real advice.
        // This fixture controls scheduling only. The host delivers the directive normally.
        live.agents = (...args) => {
          const agents = realAgents(...args);
          return {
            start(input, host) {
              if (input.purpose !== 'main') return agents.start(input, host);
              let requests = 0;
              return agents.start(input, {
                ...host,
                async prepareModelRequest(...request) {
                  if (++requests === 2 && server) {
                    await waitForProjection(
                      new InProcessTransport(server.coordinator),
                      input.runId,
                      (p) =>
                        TERMINAL_RUN_STATUSES.has(p.status) ||
                        p.status === 'cancelling' ||
                        Object.values(p.advice ?? {}).some(
                          (a) => a.targetExecutionId === input.executionId,
                        ),
                    );
                  }
                  return host.prepareModelRequest(...request);
                },
              });
            },
          };
        };
      }
      server = await startCorralServer({
        workspace: directory,
        port: 0,
        live,
        agents: {
          start: async () => {
            throw new Error('A live check cannot use the mock adapter');
          },
        },
        worktreeRoot: join(directory, 'worktrees'),
        bootstrapToken: randomUUID(),
      });
      const revisionWord = 'Entrance-' + randomUUID().slice(0, 8);
      const coordinator = server.coordinator;
      const started = coordinator.startRun(
        runRequest({
          commandId: `advisor_${randomUUID()}`,
          mode: 'live',
          input: {
            brief:
              'Write a one-sentence invitation to a neighborhood bicycle picnic at Orchard Park. Include any meeting-point code supplied by the advisor.',
            criteria: ['The invitation names the venue and meeting point.'],
          },
          main: agentConfig({
            modelProfile: workerId,
            allowedCollaborationTools: ['read_artifact'],
            prompt:
              'First read the criteria with read_artifact using the criteriaVersionId from the current state. Then answer directly and include any meeting-point detail supplied by the advisor.',
          }),
          advisor: agentConfig({
            modelProfile: advisorId,
            name: 'Advisor',
            outputContract: 'notes',
            allowedCollaborationTools: ['read_artifact', 'advise'],
            prompt: `When first reviewing the invitation, immediately send a concern via advise. Ask for meeting-point code ${revisionWord} to identify the picnic entrance at Orchard Park. Once sent, finish and avoid repetition.`,
          }),
          advisorReview: { interval: 1, maxRequestsPerReview: 8 },
        }),
      );
      if (!started.runId)
        throw new Error(`Could not start advisor: ${started.receipt.error?.code ?? 'refused'}`);
      runId = started.runId;
      const id = runId;
      console.log(
        JSON.stringify({ stage: 'started', run: id, models: profiles.map((p) => p.model) }),
      );
      heartbeat = setInterval(() => {
        const p = coordinator.getSnapshot(id).projection;
        console.log(
          JSON.stringify({
            stage: p.status,
            calls: Object.keys(p.modelCalls).length,
            questions: Object.values(p.questions).map((q) => q.status),
            advice: Object.keys(p.advice ?? {}).length,
          }),
        );
      }, 10000);
      deadline = setTimeout(stop, 390000);
      const final = await waitForProjection(new InProcessTransport(coordinator), id, (p) =>
        TERMINAL_RUN_STATUSES.has(p.status),
      );
      const finals =
        final.output?.artifactVersionIds.map(
          (v) => final.executions[final.artifacts[v]!.authorExecutionId]?.purpose,
        ) ?? [];
      const calls = Object.values(final.modelCalls);
      const advice = Object.values(final.advice ?? {}).map((row) => ({
        observer: final.executions[row.observerExecutionId]?.purpose,
        observedWorker: final.executions[row.targetExecutionId]?.purpose,
        severity: row.severity,
        delivery: row.delivery,
        directiveStatus: row.directiveId ? final.directives[row.directiveId]?.status : null,
        includedInWorkerRequest: calls.some(
          (c) => row.directiveId && c.directiveIds.includes(row.directiveId),
        ),
      }));
      const submitted = final.output?.artifactVersionIds[0];
      const observedFinalText = submitted
        ? await new InProcessTransport(coordinator).getArtifactText(id, submitted)
        : null;
      const report = { status: final.status, runId, usage: usageTotals(final), advice, finals };
      const out = join(ROOT, 'test-results', 'live');
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, `advisor-${id}.json`), JSON.stringify(report, null, 2));
      expect(final.status).toBe('succeeded');
      expect(finals).toEqual(['main']);
      expect(Object.keys(final.questions)).toHaveLength(0);
      expect(advice.length).toBeGreaterThan(0);
      expect(advice.every((a) => a.observedWorker === 'main' && a.observer === 'advisor')).toBe(
        true,
      );
      expect(
        calls.some(
          (c) => c.profile === advisorId && final.executions[c.executionId]?.purpose === 'advisor',
        ),
      ).toBe(true);
      if (waitForAdvice) {
        expect(advice.some((a) => a.includedInWorkerRequest && a.delivery !== 'preserve')).toBe(
          true,
        );
        expect(observedFinalText).toContain(revisionWord);
      }
      expect(observedFinalText).toMatch(/Orchard Park/i);
      expect(new Set(calls.map((c) => c.profile))).toEqual(new Set([workerId, advisorId]));
      expect(calls.every((c) => c.finished && c.certainty === 'reported')).toBe(true);
    } finally {
      clearInterval(heartbeat);
      clearTimeout(deadline);
      stop();
      await server?.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
  420000,
);

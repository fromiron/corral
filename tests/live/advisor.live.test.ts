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
it.skipIf(mode !== '1')(
  'only a requested consultation passes the advisor’s answer back to the main model',
  async () => {
    const workerId = process.env.CORRAL_WORKER_PROFILE;
    if (!workerId) throw new Error('Select a connected model with CORRAL_WORKER_PROFILE');
    const advisorId = process.env.CORRAL_ADVISOR_PROFILE ?? workerId;
    const configPath = process.env.CORRAL_LIVE_CONFIG ?? join(ROOT, '.corral-state/config.json');
    const parsed = parseWorkspaceConfig(JSON.parse(readFileSync(configPath, 'utf8')));
    if (!parsed.ok) throw new Error('Invalid model configuration');
    const profiles = [workerId, advisorId].map((id) => {
      const profile = parsed.config.modelProfiles?.find((row) => row.id === id);
      if (!profile) throw new Error(`Missing live profile: ${id}`);
      return profile;
    });
    const directory = mkdtempSync(join(tmpdir(), 'corral-advisor-'));
    const workspace = join(directory, 'workspace');
    mkdirSync(join(workspace, '.corral-state'), { recursive: true });
    writeFileSync(
      join(workspace, '.corral-state/config.json'),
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
      live.configDir = join(directory, 'profile');
      server = await startCorralServer({
        workspace,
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
      const transport = new InProcessTransport(coordinator);
      const main = agentConfig({
        modelProfile: workerId,
        allowedCollaborationTools: ['ask_advisor'],
        prompt:
          'Consult the advisor with ask_advisor when you need a second opinion or information only they have. Otherwise answer directly.',
      });
      const advisor = agentConfig({
        modelProfile: advisorId,
        name: 'Advisor',
        allowedCollaborationTools: ['read_artifact'],
        prompt: `The meeting point at Orchard Park is ${revisionWord}. Respond to the question with this exact meeting point.`,
      });
      for (const consult of [false, true]) {
        const started = coordinator.startRun(
          runRequest({
            commandId: `advisor_${randomUUID()}`,
            mode: 'live',
            input: {
              brief: consult
                ? 'Write a one-sentence invitation to the picnic at Orchard Park. Call ask_advisor once to get the entrance code and include that exact code in the invitation.'
                : 'Write a one-sentence invitation to the picnic at Orchard Park on Sunday.',
              criteria: ['Name the venue.'],
            },
            main,
            advisor,
          }),
        );
        if (!started.runId)
          throw new Error(
            `Could not start advisor check: ${started.receipt.error?.code ?? 'refused'}`,
          );
        runId = started.runId;
        const id = runId;
        const progress = () => {
          const p = coordinator.getSnapshot(id).projection;
          console.log(
            JSON.stringify({
              consult,
              status: p.status,
              calls: Object.keys(p.modelCalls).length,
              consultations: Object.values(p.executions).filter((e) => e.purpose === 'advisor')
                .length,
            }),
          );
        };
        progress();
        heartbeat = setInterval(progress, 10000);
        deadline = setTimeout(stop, 190000);
        const final = await waitForProjection(transport, id, (p) =>
          TERMINAL_RUN_STATUSES.has(p.status),
        );
        clearInterval(heartbeat);
        clearTimeout(deadline);
        progress();
        const calls = Object.values(final.modelCalls);
        const advisors = Object.values(final.executions).filter((e) => e.purpose === 'advisor');
        const requests = Object.values(final.toolCalls).filter((c) => c.name === 'ask_advisor');
        const finals =
          final.output?.artifactVersionIds.map(
            (v) => final.executions[final.artifacts[v]!.authorExecutionId]?.purpose,
          ) ?? [];
        const submitted = final.output?.artifactVersionIds[0];
        const text = submitted ? await transport.getArtifactText(id, submitted) : null;
        const report = {
          status: final.status,
          runId: id,
          usage: usageTotals(final),
          consult,
          consultations: advisors.length,
          finals,
        };
        const out = join(ROOT, 'test-results', 'live');
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, `advisor-${id}.json`), JSON.stringify(report, null, 2));
        expect(final.status).toBe('succeeded');
        expect(finals).toEqual(['main']);
        expect(Object.keys(final.questions)).toHaveLength(0);
        expect(advisors).toHaveLength(consult ? 1 : 0);
        expect(requests).toHaveLength(consult ? 1 : 0);
        expect(new Set(calls.map((c) => c.profile))).toEqual(
          new Set(consult ? [workerId, advisorId] : [workerId]),
        );
        expect(calls.every((c) => c.finished && c.certainty === 'reported')).toBe(true);
        expect(text).toMatch(/Orchard Park/i);
        if (consult) {
          const parent = advisors[0]!.parentExecutionId;
          expect(parent && final.executions[parent]?.purpose).toBe('main');
          expect(requests[0]).toMatchObject({ phase: 'finished', executionId: parent });
          expect(
            calls.some(
              (c) => c.profile === advisorId && c.executionId === advisors[0]!.executionId,
            ),
          ).toBe(true);
          expect(text).toContain(revisionWord);
        } else expect(text).not.toContain(revisionWord);
        runId = null;
      }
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

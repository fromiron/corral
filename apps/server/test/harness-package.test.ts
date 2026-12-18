import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PiAgentAdapter, processChannel, sdkProcessChannel } from '@corral/adapter-pi';
import { Coordinator, InMemoryRunStore, InProcessTransport, waitForProjection } from '@corral/core';
import { openDatabase } from '@corral/storage-sqlite';
import { FakeClock, SequentialIdFactory } from '@corral/testkit';
import { expect, it } from 'vitest';
import { HarnessService } from '../src/harness/service.ts';

// Explicit registry opt-in; models are local fake providers, never paid calls.
it.skipIf(process.env.CORRAL_HARNESS_NETWORK !== '1')(
  'the original Ponytail package affects only the request bound to its immutable revision',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'corral-ponytail-e2e-'));
    const db = openDatabase(':memory:');
    const clock = new FakeClock();
    const harnesses = new HarnessService({ root, db, clock });
    try {
      const review = await harnesses.discoverPackage('npm:@dietrichgebert/ponytail@5.3.2');
      expect(review.resource).toMatchObject({ name: '@dietrichgebert/ponytail', version: '5.3.2' });
      const resource = harnesses.install(review.reviewId);
      harnesses.trust(resource.hash, true);
      const profile = harnesses.saveProfile('ponytail', 0, {
        name: 'Ponytail',
        policy: 'trusted-native',
        allowedTools: ['read_artifact', 'ask_user'],
        startupCommands: ['/ponytail ultra'],
        resources: resource.extensions.map((entry) => ({
          resourceHash: resource.hash,
          entry,
          kind: 'extension',
          required: true,
        })),
      });
      const fixture = resolve(
        import.meta.dirname,
        '../../../packages/adapter-pi/test/fixtures/harness-role-worker.ts',
      );
      const store = new InMemoryRunStore();
      const transport = new InProcessTransport(
        new Coordinator({
          clock,
          ids: new SequentialIdFactory(),
          store,
          harnesses,
          models: {
            resolve: (profile) => ({
              ok: true,
              snapshot: { profile, provider: 'faux', modelId: 'faux-1', auth: 'api_key' },
            }),
          },
          agents: new PiAgentAdapter({
            spawn: () => processChannel(fixture),
            spawnSdk: () => sdkProcessChannel(fixture),
            harness: (input) => harnesses.runtimeResources(input),
            credentials: async () => 'fixture-access-token',
          }),
        }),
      );
      const results = [];
      let calls = 0;
      for (const withHarness of [true, false]) {
        const start = await transport.startRun({
          schemaVersion: '0.1',
          choice: { modelProfile: 'model-a' },
          brief: 'Is Ponytail available?',
          commandId: withHarness ? 'with' : 'without',
          mode: 'live',
          ...(withHarness
            ? { harness: { profileId: profile.profileId, revision: profile.revision } }
            : {}),
        });
        expect(start.receipt.status).toBe('applied');
        const runId = start.runId!;
        const projection = await waitForProjection(transport, runId, (p) =>
          ['succeeded', 'failed', 'cancelled'].includes(p.status),
        );
        expect(projection.status).toBe('succeeded');
        const result = projection.output?.artifactVersionIds[0];
        if (!result) throw new Error('The reply has no output artifact');
        results.push(JSON.parse(store.getArtifactText(runId, result) ?? '{}'));
        const events = store.readEvents(runId, 0);
        expect(events.filter((event) => event.type === 'harness.loaded')).toHaveLength(
          withHarness ? 1 : 0,
        );
        calls += Object.values(projection.modelCalls).length;
        expect(JSON.stringify(events)).not.toContain(root);
        expect(JSON.stringify(events)).not.toContain('fixture-access-token');
      }
      expect(results).toEqual([{ hasPonytail: true }, { hasPonytail: false }]);
      expect(calls).toBe(2);
    } finally {
      harnesses.dispose();
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  180_000,
);

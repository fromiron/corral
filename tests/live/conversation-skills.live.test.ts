import { createHash, randomUUID } from 'node:crypto';
import {
  type AgentHarnessPreview,
  canonicalJson,
  type HarnessResourceView,
  type ModelAttemptPage,
  type PackageReview,
  type ProviderPayloadRecord,
  ROLE_SKILLS_MINIMAL_BINDING,
  type SkillRef,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { InProcessTransport, waitForProjection } from '@corral/core';
import { createLiveModels, type LiveModels } from '@corral/server';
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import {
  type LiveProfileServer,
  withLiveProfile,
  writeLiveResults,
} from './fixtures/profile-server.ts';

const selectedName = 'picnic-invitation';
const otherName = 'index-format';

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`Live server returned ${response.status}`);
  return response.json();
}

async function installSkill(
  api: LiveProfileServer['api'],
  name: string,
  description: string,
  body: string,
) {
  const review = await json<PackageReview>(
    await api('/harness/documents/review', {
      kind: 'skill',
      name,
      content: `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n${body}`,
    }),
  );
  const installed = await json<HarnessResourceView>(
    await api('/harness/resources', { reviewId: review.reviewId }),
  );
  expect(installed.hash).toBe(review.resource.hash);
  // A package is trusted when it is installed; no separate approval step.
  expect(installed.trustedAt !== null).toBe(true);
  expect(installed.skills.length).toBe(1);
  const [entry] = installed.skills;
  if (!entry) throw new Error('No skill in installed document');
  expect(entry.name).toBe(name);
  const file = installed.files.find((file) => file.path === entry.entry);
  if (!file) throw new Error('Missing installed skill file');
  return {
    ref: { resourceHash: installed.hash, entry: entry.entry } satisfies SkillRef,
    payload: { name, resourceHash: installed.hash, bodyHash: file.hash, bytes: file.bytes },
  };
}

// Body delivery and listing are different facts. Observe only the advertised names on the real
// provider path, preserving its original hooks. Join our booleans to the worker's payload hash.
function catalog(text: string) {
  const listing = /<available_skills>([\s\S]*?)<\/available_skills>/.exec(text)?.[1] ?? '';
  return {
    selected: listing.includes(`<name>${selectedName}</name>`),
    other: listing.includes(`<name>${otherName}</name>`),
    // What the list of usable skills costs in every request: how many it names and its size.
    names: listing.split('<name>').length - 1,
    bytes: Buffer.byteLength(listing),
  };
}
type Listing = ReturnType<typeof catalog>;
function observeListings(live: LiveModels) {
  const byPayload = new Map<string, { context: Listing; wire: Listing }>();
  const stream = live.models.streamSimple.bind(live.models);
  live.models.streamSimple = (model, context, options) => {
    const listing = catalog(getCurrentSystemPrompt(context.messages));
    return stream(model, context, {
      ...options,
      async onPayload(payload, selected) {
        const actual = (await options?.onPayload?.(payload, selected)) ?? payload;
        const serialized = canonicalJson(JSON.parse(JSON.stringify(actual)));
        byPayload.set(createHash('sha256').update(serialized).digest('hex'), {
          context: listing,
          wire: catalog(serialized),
        });
        return actual;
      },
    });
  };
  return byPayload;
}

it.skipIf(process.env.CORRAL_CONVERSATION_SKILLS_LIVE !== '1')(
  'the request with selected skills also receives its usable library',
  async () => {
    const profileId = process.env.CORRAL_WORKER_PROFILE ?? 'deepseek-hive';
    const live = createLiveModels();
    const listings = observeListings(live);
    await withLiveProfile(
      profileId,
      300_000,
      async ({ server, api }) => {
        const { ref: selected, payload: selectedBody } = await installSkill(
          api,
          selectedName,
          'Writing a brief picnic invitation.',
          'Name the activity and invite the reader to join.',
        );
        const { ref: other } = await installSkill(
          api,
          otherName,
          'Preparing an alphabetical index.',
          'Sort entries alphabetically.',
        );
        expect(selected.resourceHash).not.toBe(other.resourceHash);
        const alternative = await json<AgentHarnessPreview>(
          await api('/harness/preview', {
            projectId: 'default',
            purpose: 'main',
            skills: [other],
          }),
        );
        const alternativeSnapshot = alternative.snapshot;
        if (!alternativeSnapshot) throw new Error('Other skill could not be resolved');
        // What a selection binds is its own entry; the rest of the library comes marked as such.
        expect(
          alternativeSnapshot.resources
            .filter((r) => !r.library)
            .map((r) => ({ resourceHash: r.hash, entry: r.entry })),
        ).toEqual([other]);
        expect(
          alternativeSnapshot.resources.some(
            (r) => r.library && r.hash === selected.resourceHash && r.entry === selected.entry,
          ),
        ).toBe(true);
        const coordinator = server.coordinator;
        const transport = new InProcessTransport(coordinator);
        const results = [];
        for (const variant of ['selected', 'plain'] as const) {
          const start = performance.now();
          const started = await transport.startRun({
            schemaVersion: '0.1',
            commandId: `conversation_skills_${randomUUID()}`,
            mode: 'live',
            choice: { modelProfile: profileId },
            brief: 'Write a one-sentence invitation to a neighborhood bicycle picnic.',
            ...(variant === 'selected' ? { invokedSkill: selected } : {}),
          });
          if (!started.runId)
            throw new Error(`Run ${variant} refused: ${started.receipt.error?.code ?? 'unknown'}`);
          const runId = started.runId;
          const snapshot = coordinator.getRunSnapshot(runId);
          if (!snapshot) throw new Error('Missing run snapshot');
          const harness = snapshot.harnesses?.main;
          const reads = new Set<string>();
          const bodies = new Set<string>();
          // Which skills the agent chose to read is its own call; the names are kept as a fact.
          const readNames = new Set<string>();
          const payloads: ProviderPayloadRecord[] = [];
          const stop = transport.subscribe(runId, 0, {
            onEvent(event) {
              if (event.type === 'skill.read') {
                const { skillName, bodyHash, path } = event.payload;
                readNames.add(skillName);
                if (path === `skills/${skillName}/SKILL.md`) reads.add(bodyHash);
              }
              if (event.type !== 'model.payload_recorded') return;
              payloads.push(event.payload);
              for (const skill of event.payload.skills ?? []) bodies.add(skill.bodyHash);
            },
          });
          try {
            const final = await waitForProjection(transport, runId, (p) =>
              TERMINAL_RUN_STATUSES.has(p.status),
            );
            const latencyMs = Math.round(performance.now() - start);
            const attempts = await json<ModelAttemptPage>(
              await api(`/model-attempts?runId=${runId}`),
            );
            const submitters = (final.output?.artifactVersionIds ?? []).map((id) => {
              const artifact = final.artifacts[id];
              return artifact && final.executions[artifact.authorExecutionId]?.purpose;
            });
            // Inspect the first provider call: its catalog cannot be confused with a read result.
            const first = listings.get(payloads[0]?.payloadHash ?? '');
            const report = {
              variant,
              profileId,
              latencyMs,
              status: final.status,
              requests: attempts.items.length,
              failures: attempts.items.flatMap((a) =>
                a.failure ? [{ code: a.failure.code, status: a.failure.status }] : [],
              ),
              submitters,
              harness: harness?.binding.profileId ?? null,
              resources: harness?.resources.length ?? 0,
              selectedEntryPinned:
                harness?.resources.some(
                  (r) =>
                    r.selectedByRole &&
                    r.hash === selected.resourceHash &&
                    r.entry === selected.entry,
                ) ?? false,
              otherEntryOffered:
                harness?.resources.some(
                  (r) => r.library && r.hash === other.resourceHash && r.entry === other.entry,
                ) ?? false,
              libraryEntries: harness?.resources.filter((r) => r.library).length ?? 0,
              otherResolutionDiffers: harness
                ? alternativeSnapshot.snapshotHash !== harness.snapshotHash
                : null,
              contextListing: first?.context ?? null,
              payloadListing: first?.wire ?? null,
              payloadRecords: payloads.length,
              read: readNames.size > 0,
              readNames: [...readNames].sort(),
              bodySent: bodies.size > 0,
            };
            results.push(report);
            writeLiveResults(process.env.CORRAL_CONVERSATION_SKILLS_OUT, results);
            console.log(JSON.stringify(report));
            expect(report.status).toBe('succeeded');
            expect(report.submitters).toEqual(['main']);
            expect(attempts.nextCursor).toBeNull();
            expect(report.requests).toBeGreaterThan(0);
            const offered = variant === 'selected';
            for (const listing of [report.contextListing, report.payloadListing]) {
              expect(listing?.selected).toBe(offered);
              expect(listing?.other).toBe(offered);
              if (!offered) expect(listing?.names).toBe(0);
            }
            // The SDK injects the invoked skill before the model can issue a read.
            expect(payloads[0]?.skills ?? []).toEqual(offered ? [selectedBody] : []);
            const expectedBodies = new Set(reads);
            if (offered) expectedBodies.add(selectedBody.bodyHash);
            expect(bodies).toEqual(expectedBodies);
            if (variant === 'selected') {
              expect(harness?.binding).toEqual(ROLE_SKILLS_MINIMAL_BINDING);
              expect(harness?.policy).toBe('strict');
              expect(
                harness?.resources
                  .filter((r) => !r.library)
                  .map((r) => ({
                    resourceHash: r.hash,
                    entry: r.entry,
                    kind: r.kind,
                    mode: r.skillMode,
                  })),
              ).toEqual([{ ...selected, kind: 'skill', mode: 'auto' }]);
              expect(report.selectedEntryPinned).toBe(true);
              expect(report.otherEntryOffered).toBe(true);
              expect(report.contextListing?.names).toBe(report.resources);
              expect(report.otherResolutionDiffers).toBe(true);
            } else {
              expect(snapshot.main.skills).toBeUndefined();
              expect(harness).toBeUndefined();
              expect(report.read).toBe(false);
            }
          } finally {
            stop();
          }
        }
      },
      live,
    );
  },
  330_000,
);

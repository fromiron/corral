import type { RunEvent } from '@corral/contracts';
import { createTextAttachment } from '@corral/core';
import { describe, expect, it } from 'vitest';
import { attachedReferences } from './attachedReferences.ts';

const pinned = createTextAttachment('Release notes.md', 'text/markdown', '# Release notes', {
  kind: 'thread',
  projectId: 'project',
  sessionId: 'session-b',
  revision: 3,
  throughEntryId: null,
  throughRunId: null,
  turns: 2,
  snapshotAt: '2026-12-07T09:00:00.000Z',
  truncated: false,
});
const steered = createTextAttachment('later.txt', 'text/plain', 'sent while running');
const payload = (runId: string, recordedAt: string, found?: { sha256: string; bytes: number }[]) =>
  ({
    type: found ? 'model.attachments_sent' : 'model.payload_recorded',
    runId,
    recordedAt,
    payload: found
      ? { modelCallId: `call-${recordedAt}`, attachments: found }
      : {
          modelCallId: `call-${recordedAt}`,
          payloadHash: 'b'.repeat(64),
          payloadBytes: 1,
          skills: [],
        },
  }) as unknown as RunEvent;
const directive = (runId: string) =>
  ({
    type: 'directive.accepted',
    runId,
    recordedAt: '2026-12-07T09:01:00.000Z',
    payload: { directiveId: 'directive', text: 'also this', attachments: [steered] },
  }) as unknown as RunEvent;
const entries = [{ runId: 'run-1', attachments: [pinned] }];
const states = (events: RunEvent[]) =>
  attachedReferences('run-1', entries, events).map((item) => [item.name, item.state]);

describe('offered and injected attachments', () => {
  it('says injected only when a sent request recorded the body of that attachment', () => {
    expect(
      states([
        payload('run-1', '2026-12-07T09:02:00.000Z', []),
        payload('run-1', '2026-12-07T09:03:00.000Z', [
          { sha256: pinned.sha256, bytes: pinned.bytes },
        ]),
        payload('run-1', '2026-12-07T09:04:00.000Z', [
          { sha256: pinned.sha256, bytes: pinned.bytes },
        ]),
      ]),
    ).toEqual([['Release notes.md', { kind: 'injected', recordedAt: '2026-12-07T09:03:00.000Z' }]]);
  });

  it('keeps an offered attachment unconfirmed without a checking record, and not found with one', () => {
    expect(states([payload('run-1', '2026-12-07T09:02:00.000Z')])).toEqual([
      ['Release notes.md', { kind: 'unconfirmed' }],
    ]);
    expect(
      states([
        payload('run-1', '2026-12-07T09:02:00.000Z', [
          { sha256: pinned.sha256, bytes: pinned.bytes + 1 },
        ]),
      ]),
    ).toEqual([['Release notes.md', { kind: 'not_found' }]]);
  });

  it('counts only requests sent after the attachment was offered', () => {
    expect(
      states([
        payload('run-1', '2026-12-07T09:02:00.000Z', [
          { sha256: pinned.sha256, bytes: pinned.bytes },
        ]),
        directive('run-1'),
      ]),
    ).toEqual([
      ['Release notes.md', { kind: 'injected', recordedAt: '2026-12-07T09:02:00.000Z' }],
      ['later.txt', { kind: 'unconfirmed' }],
    ]);
  });

  it('reads only the shown run, adding what its directives offered', () => {
    const events = [
      payload('run-2', '2026-12-07T09:02:00.000Z', [
        { sha256: pinned.sha256, bytes: pinned.bytes },
      ]),
      directive('run-1'),
      directive('run-2'),
    ];
    expect(states(events)).toEqual([
      ['Release notes.md', { kind: 'unconfirmed' }],
      ['later.txt', { kind: 'unconfirmed' }],
    ]);
    expect(attachedReferences('run-3', entries, events)).toEqual([]);
    expect(attachedReferences(null, entries, events)).toEqual([]);
  });
});

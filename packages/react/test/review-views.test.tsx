import { type Receipt, type RunCommand, RunEvent } from '@corral/contracts';
import { applyEvent } from '@corral/core';
import { runSnapshot } from '@corral/testkit';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { diffLines } from '../src/artifacts/diff.ts';
import { ApprovalPanel } from '../src/components/ApprovalPanel.tsx';
import { ArtifactViewer } from '../src/components/ArtifactViewer.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { createRunSession } from '../src/run/session.ts';
import { projectionWith } from '../src/stories/fixtures.tsx';

const snapshot = runSnapshot();
const issue = (criterion: number, text: string, evidenceRefs: string[] = ['draft_2']) => ({
  criterion,
  issue: text,
  evidenceRefs,
});
function reviewEvidence(findings = [issue(1, 'Cite a primary source')]) {
  const criteriaVersionId = snapshot.criteriaVersionId;
  const runId = 'run_review';
  const artifactTexts: Record<string, string> = {
    [criteriaVersionId]: snapshot.input.criteria.join('\n'),
    draft_2: 'Revised draft',
  };
  const projection = projectionWith({
    runId,
    status: 'awaiting_user',
    currentCriteriaVersionId: criteriaVersionId,
    controlRevision: 3,
    approvals: {
      final: {
        approvalId: 'final',
        kind: 'final_output',
        subjectVersionIds: ['draft_2'],
        criteriaVersionId,
        status: 'pending',
      },
    },
  });
  function record(id: string, name: string, version: number, inputArtifactVersionIds: string[]) {
    const modelCallId = 'call_' + id;
    const executionId = 'exec_' + id;
    const contextSnapshotId = 'ctx_' + id;
    projection.modelCalls[modelCallId] = {
      modelCallId,
      executionId,
      contextSnapshotId,
      profile: 'model-a',
      configRevision: 0,
      directiveIds: [],
      inputArtifactVersionIds,
      finished: true,
      usage: null,
      rawUsage: null,
      certainty: null,
    };
    projection.artifacts[id] = {
      artifactVersionId: id,
      artifactId: name,
      name,
      version,
      parentVersionId: version === 2 ? 'draft_1' : null,
      contract: 'draft',
      contentHash: 'b'.repeat(64),
      byteLength: 10,
      authorExecutionId: executionId,
      modelCallId,
      contextSnapshotId,
      submitted: true,
      configRevision: 0,
      criteriaVersionId,
      inputArtifactVersionIds,
      bodyAvailable: id === 'draft_2',
    };
  }
  record('draft_2', 'draft', 2, ['draft_1']);
  record('draft_1', 'draft', 1, []);
  const sendCommand = vi.fn(
    async (command: RunCommand): Promise<Receipt> => ({
      commandId: command.commandId,
      runId,
      status: 'applied',
      acceptedSeq: 1,
      target: 'approval:final',
      requestedBoundary: 'immediate',
      relatedEventIds: ['resolved'],
    }),
  );
  const session = createRunSession({
    sendCommand,
    getArtifactText: async (_run: string, id: string) => artifactTexts[id] ?? null,
  } as never);
  session.setState({ runId, projection, snapshot, artifactTexts });
  const review: import('@corral/contracts').ReviewSubmission = {
    attemptId: 'attempt_1',
    artifactVersionId: 'draft_2',
    criteriaVersionId,
    verdict: 'revise',
    summary: 'Check the source',
    evidenceRefs: ['draft_2'],
    findings,
  };
  function reviewed() {
    projection.status = 'succeeded';
    projection.output = { artifactVersionIds: ['draft_2'] };
    projection.approvals = {};
    return { projection, session, review };
  }
  return { projection, session, sendCommand, reviewed };
}

const wrap = (ui: React.ReactNode) =>
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      {ui}
    </IntlProvider>,
  );

describe('line diff', () => {
  it('keeps the original alignment when repeated lines admit two equal edits', () => {
    const tail = Array.from({ length: 64 }, (_, i) => `unchanged ${i}`);
    const suffix = `${tail.join('\n')}\n`;
    expect(diffLines(`a\nb\na\n${suffix}`, `b\na\na\n${suffix}`)).toEqual([
      { kind: 'removed', text: 'a' },
      { kind: 'same', text: 'b' },
      { kind: 'same', text: 'a' },
      { kind: 'added', text: 'a' },
      ...tail.map((text) => ({ kind: 'same', text })),
      { kind: 'same', text: '' },
    ]);
  });

  it('aligns a large file with few changes instead of replacing it whole', () => {
    const before = Array.from({ length: 4000 }, (_, i) => `line ${i}`);
    const after = before.map((line, i) => (i % 10 === 0 ? `changed ${i}` : line));
    const lines = diffLines(before.join('\n'), after.join('\n'));
    expect(lines.filter((l) => l.kind === 'same')).toHaveLength(3600);
    expect(lines.filter((l) => l.kind === 'added')).toHaveLength(400);
    expect(lines.filter((l) => l.kind === 'removed')).toHaveLength(400);
    // Order is kept: every line of the new version appears, in order.
    expect(lines.filter((l) => l.kind !== 'removed').map((l) => l.text)).toEqual(after);
    expect(lines.filter((l) => l.kind !== 'added').map((l) => l.text)).toEqual(before);
  });

  it('keeps shared lines and marks what was removed and added', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'B' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
  });
});

describe('approvals and reviews in Studio', () => {
  it('submits the exact version shown and waits for the recorded decision', async () => {
    const { session, projection, sendCommand } = reviewEvidence();
    const approval = Object.values(projection.approvals).find((a) => a.status === 'pending');
    if (!approval) throw new Error('approval fixture');
    const open = vi.fn();
    wrap(<ApprovalPanel session={session} onOpenArtifact={open} />);
    const card = screen.getByTestId(`approval-${approval?.approvalId}`);
    for (const id of approval.subjectVersionIds) {
      const artifact = projection.artifacts[id];
      if (!artifact) throw new Error('approval artifact fixture');
      const target = within(card).getByRole('button', {
        name: `${artifact.name} v${artifact.version}`,
      });
      expect(target).toHaveAttribute('title', id);
      fireEvent.click(target);
      expect(open).toHaveBeenLastCalledWith(id);
    }
    // The criteria it is judged against are on the card, from the run's snapshot.
    await waitFor(() => expect(card).toHaveTextContent(snapshot.input.criteria[0] ?? 'missing'));
    // UX-11: the approve button names what approving this step does.
    fireEvent.click(
      within(card).getByRole('button', {
        name: /^(Continue with this version|Confirm as final result)$/,
      }),
    );
    await waitFor(() =>
      expect(sendCommand).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'resolve_approval',
          runId: projection.runId,
          expectedControlRevision: 3,
          payload: { approvalId: 'final', subjectVersionId: 'draft_2', decision: 'approve' },
        }),
      ),
    );
    expect(session.getState().projection?.approvals.final?.status).toBe('pending');
    const event = RunEvent.parse({
      schemaVersion: '0.1',
      type: 'approval.resolved',
      runId: projection.runId,
      runSeq: 1,
      eventId: 'resolved',
      actor: { kind: 'user', id: 'user' },
      recordedAt: '2026-12-01T12:00:00.000Z',
      causedByEventIds: [],
      payload: {
        approvalId: 'final',
        decision: 'approve',
        actor: 'user',
        subjectVersionIds: ['draft_2'],
      },
    });
    act(() => session.setState({ projection: applyEvent(projection, event) }));
    expect(session.getState().projection?.approvals.final?.status).toBe('approved');
    expect(screen.queryByTestId('approval-final')).toBeNull();
  });

  it('keeps recorded review evidence without opening older artifact bodies', async () => {
    const { session, projection, review } = reviewEvidence().reviewed();
    const drafts = Object.values(projection.artifacts).filter((a) => a.name === 'draft');
    const [draft1, draft2] = drafts.sort((a, b) => a.version - b.version);
    const earlier = draft1!.artifactVersionId;
    wrap(
      <ArtifactViewer
        session={session}
        review={review}
        versionId={draft2?.artifactVersionId ?? ''}
        onClose={vi.fn()}
      />,
    );
    const viewer = await screen.findByTestId('artifact-viewer');
    expect(viewer).toHaveTextContent('Version 2');
    // The observed input remains as metadata; its older body is not a navigation target.
    expect(viewer).toHaveTextContent(earlier);
    expect(within(viewer).queryByRole('button', { name: earlier })).toBeNull();
    expect(within(viewer).queryByRole('button', { name: /Compare with|New run from/ })).toBeNull();
    expect(viewer.querySelector('[data-diff]')).toBeNull();

    expect(viewer).toHaveTextContent('Revise');
    expect(viewer).toHaveTextContent('Cite a primary source');
    await waitFor(() => expect(viewer).toHaveTextContent('Revised draft'));
  });
  it('retains the verdict when the reviewed body is released, never assigning it to an earlier result', async () => {
    const { session, projection, review } = reviewEvidence().reviewed();
    projection.artifacts.draft_2!.bodyAvailable = false;
    const current = wrap(
      <ArtifactViewer session={session} versionId="draft_2" review={review} onClose={vi.fn()} />,
    );
    expect(await screen.findByTestId('review-verdict')).toHaveTextContent('Cite a primary source');
    expect(current.container).not.toHaveTextContent('Revised draft');
    current.unmount();
    const old = wrap(
      <ArtifactViewer session={session} versionId="draft_1" review={review} onClose={vi.fn()} />,
    );
    expect(old.container).not.toHaveTextContent('Cite a primary source');
  });
  it('lists what an issue cites without opening an id the run never made', async () => {
    const { session, review } = reviewEvidence([
      issue(1, 'Cite the source.', ['draft_1', 'note_7']),
    ]).reviewed();
    wrap(
      <ArtifactViewer
        session={session}
        review={review}
        versionId={review.artifactVersionId}
        onClose={vi.fn()}
      />,
    );
    const viewer = await screen.findByTestId('artifact-viewer');
    await waitFor(() => expect(viewer).toHaveTextContent('Cite the source.'));
    expect(viewer).toHaveTextContent('Cited · draft_1 · note_7');
    expect(within(viewer).queryByRole('button', { name: 'note_7' })).toBeNull();
  });

  it('writes on each issue the criterion its record names, and says so when it names none', async () => {
    const { session, review } = reviewEvidence([issue(1, 'First.'), issue(9, 'Ninth.')]).reviewed();
    const first = session.getState().snapshot?.input.criteria[0] ?? 'missing';
    wrap(
      <ArtifactViewer
        session={session}
        review={review}
        versionId={review.artifactVersionId}
        onClose={vi.fn()}
      />,
    );
    const viewer = await screen.findByTestId('artifact-viewer');
    await waitFor(() => expect(viewer).toHaveTextContent('First.'));
    const item = (reason: string) => within(viewer).getByText(reason).closest('li');
    expect(item('First.')).toHaveTextContent(`Required · Criterion 1 · ${first}`);
    expect(item('Ninth.')).toHaveTextContent('Required · No such criterion (c9)');
  });
});

describe('Run controls artifact input paths', () => {
  it('does not link a later accepted instruction to an older request result', async () => {
    const { session, projection } = reviewEvidence();
    const artifact = Object.values(projection.artifacts).find((a) => a.modelCallId);
    if (!artifact) throw new Error('artifact fixture');
    const call = projection.modelCalls[artifact.modelCallId ?? ''];
    if (!call) throw new Error('call fixture');
    session.setState({
      projection: {
        ...projection,
        directives: {
          ...projection.directives,
          dir_late: {
            directiveId: 'dir_late',
            targetExecutionId: artifact.authorExecutionId,
            text: 'Late instruction must stay out',
            origin: 'user',
            delivery: 'next_request',
            status: 'queued',
            commandId: 'cmd_late',
            acceptedSeq: projection.lastSeq,
            contextSnapshotId: null,
            modelCallId: null,
            reason: null,
          },
        },
      },
    });
    wrap(
      <ArtifactViewer session={session} versionId={artifact.artifactVersionId} onClose={vi.fn()} />,
    );
    const paths = screen.getByTestId('artifact-lineage');
    expect(paths).toHaveTextContent(call.modelCallId);
    expect(paths).toHaveTextContent(call.contextSnapshotId);
    expect(paths).not.toHaveTextContent('Late instruction must stay out');
    expect(
      within(paths).getByText('Instructions in the producing request').nextSibling,
    ).toHaveTextContent('None recorded');
  });

  it('separates request directives from directives carried through an input artifact', async () => {
    const { session, projection } = reviewEvidence();
    const drafts = Object.values(projection.artifacts)
      .filter((a) => a.name === 'draft')
      .sort((a, b) => a.version - b.version);
    const [first, second] = drafts;
    if (!first?.modelCallId || !second?.modelCallId) throw new Error('draft fixtures');
    const firstCall = projection.modelCalls[first.modelCallId];
    const secondCall = projection.modelCalls[second.modelCallId];
    if (!firstCall || !secondCall) throw new Error('call fixtures');
    session.setState({
      projection: {
        ...projection,
        directives: {
          ...projection.directives,
          dir_indirect: {
            directiveId: 'dir_indirect',
            targetExecutionId: first.authorExecutionId,
            text: 'Earlier instruction',
            origin: 'user',
            delivery: 'next_request',
            status: 'delivered',
            commandId: 'cmd_indirect',
            acceptedSeq: 1,
            modelCallId: firstCall.modelCallId,
            contextSnapshotId: firstCall.contextSnapshotId,
            reason: null,
          },
          dir_direct: {
            directiveId: 'dir_direct',
            targetExecutionId: second.authorExecutionId,
            text: 'Current instruction',
            origin: 'user',
            delivery: 'next_request',
            status: 'delivered',
            commandId: 'cmd_direct',
            acceptedSeq: 2,
            modelCallId: secondCall.modelCallId,
            contextSnapshotId: secondCall.contextSnapshotId,
            reason: null,
          },
        },
        modelCalls: {
          ...projection.modelCalls,
          [firstCall.modelCallId]: { ...firstCall, directiveIds: ['dir_indirect'] },
          [secondCall.modelCallId]: { ...secondCall, directiveIds: ['dir_direct'] },
        },
      },
    });
    wrap(
      <ArtifactViewer session={session} versionId={second.artifactVersionId} onClose={vi.fn()} />,
    );
    const paths = screen.getByTestId('artifact-lineage');
    expect(
      within(paths).getByText('Instructions in the producing request').nextSibling,
    ).toHaveTextContent('dir_direct');
    expect(
      within(paths).getByText('Instructions through input versions').nextSibling,
    ).toHaveTextContent('dir_indirect');
    expect(
      within(paths).getByText('Instructions in the producing request').nextSibling,
    ).not.toHaveTextContent('dir_indirect');
  });
});

it('opens the recorded criteria version as safe text and keeps Close available', async () => {
  const { session, projection } = reviewEvidence();
  const artifact = Object.values(projection.artifacts).find(
    (a) => a.criteriaVersionId && a.modelCallId,
  );
  if (!artifact?.criteriaVersionId) throw new Error('criteria fixture');
  const onClose = vi.fn();
  wrap(
    <ArtifactViewer session={session} versionId={artifact.artifactVersionId} onClose={onClose} />,
  );
  fireEvent.click(screen.getByRole('button', { name: artifact.criteriaVersionId }));
  const viewer = await screen.findByTestId('artifact-viewer');
  await waitFor(() => expect(viewer).toHaveTextContent(snapshot.input.criteria[0] ?? 'missing'));
  expect(viewer).toHaveTextContent('Recorded reference');
  fireEvent.click(within(viewer).getByRole('button', { name: 'Close' }));
  expect(onClose).toHaveBeenCalledOnce();
});

it('opens a durable tool-result input reference as literal text', async () => {
  const { session, projection } = reviewEvidence();
  const artifact = Object.values(projection.artifacts).find((a) => a.modelCallId);
  if (!artifact) throw new Error('artifact fixture');
  session.setState({
    projection: {
      ...projection,
      artifacts: {
        ...projection.artifacts,
        [artifact.artifactVersionId]: { ...artifact, inputArtifactVersionIds: ['source_1'] },
      },
      toolCalls: {
        ...projection.toolCalls,
        tool_source: {
          toolCallId: 'tool_source',
          executionId: artifact.authorExecutionId,
          name: 'read_url',
          status: 'requested',
          reason: null,
          resultRef: 'source_1',
        },
      },
    },
    artifactTexts: {
      ...session.getState().artifactTexts,
      source_1: '<script>bad()</script> Verified document source',
    },
  });
  wrap(
    <ArtifactViewer session={session} versionId={artifact.artifactVersionId} onClose={vi.fn()} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'source_1' }));
  const viewer = await screen.findByTestId('artifact-viewer');
  expect(viewer).toHaveTextContent('<script>bad()</script> Verified document source');
  expect(viewer.querySelector('script')).toBeNull();
});

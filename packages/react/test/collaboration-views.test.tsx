import { Coordinator, InProcessTransport, waitForProjection } from '@corral/core';
import { FakeClock, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { ArtifactViewer } from '../src/components/ArtifactViewer.tsx';
import { QuestionsPanel } from '../src/components/QuestionsPanel.tsx';
import { TaskBoard } from '../src/components/TaskBoard.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { createRunSession } from '../src/run/session.ts';
import { parallelInvestigation } from '../src/stories/fixtures.tsx';

/** A finished run of the collaboration fixture, followed by a real session. */
async function finishedRun() {
  const clock = new FakeClock();
  const transport = new InProcessTransport(
    new Coordinator({
      clock,
      ids: new SequentialIdFactory(),
      timers: clock,
      agents: new ScriptedAgentAdapter({ collaborate: true, turns: 1 }),
    }),
  );
  const session = createRunSession(transport);
  await session.getState().start(parallelInvestigation());
  const runId = session.getState().runId ?? '';
  await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
  for (let i = 0; i < 50 && session.getState().projection?.status !== 'succeeded'; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  return session;
}

const wrap = (ui: React.ReactNode) =>
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      {ui}
    </IntlProvider>,
  );

describe('Task Board and questions', () => {
  it('lists every task with its owner, parent and submitted versions', async () => {
    const session = await finishedRun();
    const onOpen = vi.fn();
    wrap(<TaskBoard session={session} onOpenArtifact={onOpen} />);
    const p = session.getState().projection;
    const helpers = Object.values(p?.executions ?? {}).filter((e) => e.purpose === 'inspect');
    expect(helpers).toHaveLength(2);
    for (const helper of helpers) {
      const row = screen.getByTestId(`task-${helper?.taskId}`);
      expect(row).toHaveTextContent('Investigator');
      expect(row).toHaveTextContent('Completed');
      // The parent is named and linked, so the call tree is one click away.
      const parent = within(row).getByRole('link', { name: /Assistant/ });
      expect(parent.getAttribute('href')).toBe(`#execution-${helper?.parentExecutionId}`);
      const version = p?.tasks[helper?.taskId ?? '']?.submittedArtifactVersionIds[0];
      fireEvent.click(within(row).getByRole('button', { name: version }));
      expect(onOpen).toHaveBeenLastCalledWith(version);
    }
  });

  it('goes from a question to its responder and the answer', async () => {
    const session = await finishedRun();
    wrap(<QuestionsPanel session={session} onOpenArtifact={vi.fn()} />);
    const p = session.getState().projection;
    const [question] = Object.values(p?.questions ?? {});
    const item = screen.getByTestId(`question-${question?.questionId}`);
    expect(item).toHaveTextContent('Investigator');
    expect(item).toHaveTextContent('Assistant');
    expect(item).toHaveTextContent('Answered');
    expect(item).toHaveTextContent(question?.body ?? 'missing');
    const responder = within(item).getByRole('link', { name: /Assistant/ });
    expect(responder.getAttribute('href')).toBe(
      `#execution-${question?.answer?.responderExecutionId}`,
    );
    expect(item).toHaveTextContent(question?.answer?.body.split('\n')[0] ?? 'missing');
  });

  it('shows an artifact version as safe Markdown, with where it came from', async () => {
    const session = await finishedRun();
    const p = session.getState().projection;
    const versionId = p?.output?.artifactVersionIds[0] ?? '';
    await session.getState().loadArtifact(versionId);
    wrap(<ArtifactViewer session={session} versionId={versionId} onClose={vi.fn()} />);
    const viewer = screen.getByTestId('artifact-viewer');
    expect(viewer).toHaveTextContent('answer');
    expect(viewer).toHaveTextContent('Version 1');
    expect(viewer).toHaveTextContent('Assistant');
    expect(viewer.querySelector('script')).toBeNull();
    expect(viewer).toHaveTextContent(
      session.getState().artifactTexts[versionId]?.split('\n')[0] ?? 'x',
    );
  });
});

it('shows that the logical question timeout stops during a user pause', async () => {
  const session = await finishedRun();
  const p = session.getState().projection;
  const question = Object.values(p?.questions ?? {})[0];
  if (!p || !question) throw new Error('question fixture');
  session.setState({
    projection: {
      ...p,
      status: 'paused',
      questions: {
        ...p.questions,
        [question.questionId]: { ...question, status: 'open', answer: null },
      },
    },
  });
  wrap(<QuestionsPanel session={session} onOpenArtifact={vi.fn()} />);
  const row = screen.getByTestId(`question-${question.questionId}`);
  expect(row).toHaveTextContent('The question timeout is paused.');
  expect(row).not.toHaveTextContent(`Waiting for a reply until ${question.deadline}`);
});

it('links an open question to its target attempt even after a retry of the same task', async () => {
  const session = await finishedRun();
  const projection = session.getState().projection!;
  const question = Object.values(projection.questions)[0]!;
  const original = projection.executions[question.targetExecutionId]!;
  const retry = {
    ...original,
    executionId: 'retry',
    previousExecutionId: original.executionId,
    attemptNo: 2,
  };
  session.setState({
    projection: {
      ...projection,
      executions: { ...projection.executions, retry },
      questions: {
        [question.questionId]: {
          ...question,
          targetExecutionId: retry.executionId,
          status: 'open',
          answer: null,
        },
      },
    },
  });
  wrap(<QuestionsPanel session={session} onOpenArtifact={vi.fn()} />);
  const item = screen.getByTestId(`question-${question.questionId}`);
  expect(within(item).getByRole('link', { name: 'Assistant' })).toHaveAttribute(
    'href',
    '#execution-retry',
  );
});

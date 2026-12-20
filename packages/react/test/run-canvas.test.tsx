import type { ModelProfileSnapshot, RunEvent } from '@corral/contracts';
import type { RunProjection } from '@corral/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Profiler } from 'react';
import { IntlProvider } from 'use-intl';
import { afterAll, assert, beforeAll, describe, expect, it, vi } from 'vitest';
import { RunCanvas } from '../src/components/RunCanvas.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import * as agentGraph from '../src/run/agent-graph.ts';
import { projectionWith, sessionStore } from '../src/stories/fixtures.tsx';

beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterAll(() => vi.restoreAllMocks());

const execution = (
  executionId: string,
  nodeId: string,
  extra: Partial<RunProjection['executions'][string]> = {},
): RunProjection['executions'][string] => ({
  executionId,
  name: nodeId,
  taskId: nodeId,
  purpose: extra.parentExecutionId ? 'inspect' : 'main',
  attemptNo: 1,
  parentExecutionId: null,
  previousExecutionId: null,
  depth: 0,
  modelProfile: 'model-a',
  configRevision: 0,
  criteriaVersionId: null,
  status: 'succeeded',
  activity: null,
  waitingOn: null,
  modelCallIds: [],
  error: null,
  ...extra,
});

const model = (profile: string, modelId: string, provider = 'openai'): ModelProfileSnapshot => ({
  profile,
  provider,
  modelId,
  auth: 'mock',
});

const modelPatch = (
  patchId: string,
  purpose: 'main' | 'inspect',
  revision: number,
  snapshot: ModelProfileSnapshot,
): RunProjection['patches'][string] => ({
  patchId,
  kind: 'execution_future',
  scope: { purpose },
  before: {},
  after: { modelProfile: snapshot.profile, modelSnapshot: snapshot },
  controlRevision: revision,
  executionIds: [],
});

function renderCanvas(projection: RunProjection, onSelectNode = vi.fn()) {
  const session = sessionStore({ runId: 'run_canvas', projection });
  let commits = 0;
  const view = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <Profiler id="run-canvas" onRender={() => commits++}>
        <RunCanvas session={session} selectedNodeId={null} onSelectNode={onSelectNode} />
      </Profiler>
    </IntlProvider>,
  );
  return { view, session, commits: () => commits, reset: () => (commits = 0) };
}

describe('RunCanvas', () => {
  it('offers one caller-specific consultation control on map and list, and only draws an actual reply', async () => {
    const lead = execution('lead', 'author');
    const worker = execution('worker', 'audit', { parentExecutionId: 'lead' });
    const p = projectionWith({ executions: { lead, worker }, executionOrder: ['lead', 'worker'] });
    for (const [index, caller] of [lead, worker, lead, lead].entries()) {
      const id = `consult_${index}`;
      const toolCallId = `ask_${index}`;
      p.executions[id] = execution(id, id, {
        purpose: 'advisor',
        parentExecutionId: caller.executionId,
        status: index === 1 ? 'active' : 'succeeded',
        consultation: { toolCallId, questionRef: `advice_${id}` },
      });
      p.executionOrder.push(id);
      p.toolCalls[toolCallId] = {
        toolCallId,
        executionId: caller.executionId,
        status: 'requested',
        name: 'ask_advisor',
        phase: index === 1 ? 'running' : 'finished',
        reason: null,
        resultRef: index === 1 ? null : `result_${id}`,
      };
    }
    const session = sessionStore({ runId: 'run_canvas', projection: p });
    const canvas = (display: 'map' | 'list') => (
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunCanvas
          session={session}
          display={display}
          selectedNodeId={null}
          onSelectNode={() => {}}
          renderNodePreview={(_id, { callerId }) => <output>{callerId ?? 'Everyone'}</output>}
        />
      </IntlProvider>
    );
    const view = render(canvas('map'));
    expect(document.querySelectorAll('[data-agent-id]')).toHaveLength(3);
    const advisor = document.querySelector('[data-agent-id="consult_0"] button');
    expect(advisor).toHaveTextContent('2 callers · 3 replies delivered');
    expect(advisor).toHaveTextContent('model-a');
    expect(document.querySelectorAll('[data-advice-question]')).toHaveLength(2);
    expect(document.querySelectorAll('[data-advice-return]')).toHaveLength(1);
    expect(
      document.querySelector('[data-advice-question="audit"]')?.classList.contains('flow-dash'),
    ).toBe(true);
    expect(
      document.querySelector('[data-advice-return="author"]')?.classList.contains('flow-dash'),
    ).toBe(false);
    const main = screen.getByRole('button', { name: /author.*3 consultations/ });
    await act(async () => fireEvent.click(main));
    expect((await screen.findByRole('dialog')).textContent).toContain('author');
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Close quick information' })),
    );
    const pending = p.executions.consult_1;
    const asking = p.toolCalls.ask_1;
    assert.isDefined(pending);
    assert.isDefined(asking);
    await act(async () =>
      session.setState({
        projection: {
          ...p,
          executions: {
            ...p.executions,
            consult_1: { ...pending, status: 'succeeded' },
          },
          toolCalls: {
            ...p.toolCalls,
            ask_1: { ...asking, phase: 'finished', resultRef: 'result_consult_1' },
          },
        },
      }),
    );
    expect(document.querySelectorAll('[data-advice-return]')).toHaveLength(2);
    expect(screen.getAllByText(messages.Advice.question)).toHaveLength(1);
    expect(screen.getAllByText(messages.Advice.response)).toHaveLength(1);
    expect(
      document.querySelector('[data-advice-question="audit"]')?.classList.contains('flow-dash'),
    ).toBe(false);
    view.rerender(canvas('list'));
    expect(screen.getByRole('button', { name: /author.*3 consultations/ })).toBeTruthy();
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: /audit.*1 consultation/ })),
    );
    expect((await screen.findByRole('dialog')).textContent).toContain('audit');
  });
  it('waits for the initial replay prefix before mounting observed nodes', async () => {
    const projection = projectionWith({
      executions: { writer: execution('writer', 'write') },
      executionOrder: ['writer'],
    });
    const session = sessionStore({
      runId: 'run_canvas',
      projection,
      initialLoadSeq: null,
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunCanvas session={session} selectedNodeId={null} onSelectNode={() => {}} />
      </IntlProvider>,
    );
    await act(async () => {});
    expect(document.querySelectorAll('[data-agent-id]')).toHaveLength(0);
    await act(async () => session.setState({ initialLoadSeq: 3 }));
    expect(document.querySelectorAll('[data-agent-id]')).toHaveLength(0);
    await act(async () => session.setState({ initialLoadSeq: undefined }));
    expect(document.querySelectorAll('[data-agent-id]')).toHaveLength(1);
    expect(document.querySelector('[data-agent-id="write"]')).not.toBeNull();
  });

  it('first arranges the complete initial prefix instead of retaining partial replay positions', async () => {
    const root = execution('root', 'research', { status: 'active' });
    const helper = execution('helper', 'helper', { parentExecutionId: 'root' });
    const writer = execution('writer', 'write', { parentExecutionId: 'root' });
    const partial = projectionWith({
      executions: { root, helper },
      executionOrder: ['root', 'helper'],
    });
    const complete = projectionWith({
      executions: { root, helper, writer },
      executionOrder: ['root', 'helper', 'writer'],
    });
    const session = sessionStore({
      runId: 'run_canvas',
      projection: partial,
      initialLoadSeq: 3,
    });
    const canvas = (owner: typeof session) => (
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunCanvas session={owner} selectedNodeId={null} onSelectNode={() => {}} />
      </IntlProvider>
    );
    const positions = () =>
      Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>('[data-agent-id]')].map((node) => [
          node.dataset.agentId,
          node.style.transform,
        ]),
      );
    const view = render(canvas(session));
    await act(async () => session.setState({ projection: complete, initialLoadSeq: undefined }));
    const afterReplay = positions();
    expect(Object.keys(afterReplay).sort()).toEqual(['helper', 'research', 'write']);
    view.unmount();
    render(canvas(sessionStore({ runId: 'run_canvas', projection: complete })));
    await act(async () => {});
    expect(positions()).toEqual(afterReplay);
  });

  it('shows one observed agent with its model and retry count and reports its exact node', async () => {
    const onSelectNode = vi.fn();
    renderCanvas(
      projectionWith({
        executions: {
          w1: execution('w1', 'write', {
            taskId: 'write',
            status: 'failed',
            modelProfile: 'observed-profile',
          }),
          w2: execution('w2', 'write', {
            taskId: 'write',
            attemptNo: 2,
            previousExecutionId: 'w1',
            status: 'active',
            modelProfile: 'observed-profile',
          }),
        },
        executionOrder: ['w1', 'w2'],
      }),
      onSelectNode,
    );
    await act(async () => {});
    const writer = document.querySelector('[data-agent-id="write"]');
    expect(document.querySelectorAll('[data-agent-id]')).toHaveLength(1);
    expect(writer?.textContent).toContain('write');
    expect(writer?.textContent).toContain('observed-profile');
    expect(writer?.textContent).not.toContain('model-a');
    expect(writer?.textContent).toContain('2 executions');
    expect(writer?.querySelector('[data-run-status]')?.getAttribute('data-run-status')).toBe(
      'active',
    );
    // A working agent keeps the kit's breathing halo behind its mark.
    expect(
      [...(writer?.querySelectorAll('span[aria-hidden="true"]') ?? [])].some((span) =>
        span.getAttribute('style')?.includes('color-mix'),
      ),
    ).toBe(true);
    const button = writer?.querySelector('button');
    expect(button).toBeTruthy();
    fireEvent.click(screen.getByText('observed-profile'));
    expect(onSelectNode).toHaveBeenCalledWith('write', button);
    fireEvent.click(screen.getByText('write'));
    expect(onSelectNode).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('group', { name: 'Run graph' })).toBeTruthy();
  });

  it('shows concurrent waiting and failed tasks with the same name independently', async () => {
    renderCanvas(
      projectionWith({
        executions: {
          failed: execution('failed', 'failed', { name: 'write', status: 'failed' }),
          waiting: execution('waiting', 'write', { status: 'waiting_message' }),
        },
        executionOrder: ['failed', 'waiting'],
      }),
    );
    await act(async () => {});
    expect(document.querySelector('[data-agent-id="write"]')?.textContent).toContain(
      'Waiting for a reply',
    );
    expect(document.querySelector('[data-agent-id="failed"]')?.textContent).toContain('Failed');
    expect(document.querySelectorAll('[data-agent-id]')).toHaveLength(2);
  });

  it('breathes an amber halo on an agent awaiting approval and none on a finished one', async () => {
    renderCanvas(
      projectionWith({
        executions: {
          writer: execution('writer', 'write', { status: 'waiting_approval' }),
          reviewer: execution('reviewer', 'review'),
        },
        executionOrder: ['writer', 'reviewer'],
      }),
    );
    await act(async () => {});
    const halo = (id: string) =>
      [...document.querySelectorAll(`[data-agent-id="${id}"] span[aria-hidden="true"]`)]
        .map((span) => span.getAttribute('style') ?? '')
        .find((style) => style.includes('color-mix'));
    expect(halo('write')).toContain('var(--warning)');
    expect(halo('review')).toBeUndefined();
  });

  it('names the model resolved for the observed execution profile', async () => {
    renderCanvas(
      projectionWith({
        executions: { writer: execution('writer', 'write', { modelProfile: 'used-profile' }) },
        executionOrder: ['writer'],
        modelProfiles: {
          'used-profile': {
            profile: 'used-profile',
            provider: 'openai',
            modelId: 'recorded-model',
            auth: 'mock',
          },
        },
      }),
    );
    await act(async () => {});
    const writer = document.querySelector('[data-agent-id="write"]');
    expect(writer?.textContent).toContain('recorded-model');
    expect(writer?.textContent).not.toContain('model-a');
  });

  it('uses the latest matching purpose patch no later than the observed execution revision', async () => {
    renderCanvas(
      projectionWith({
        executions: {
          writer: execution('writer', 'write', { modelProfile: 'patched', configRevision: 2 }),
        },
        executionOrder: ['writer'],
        modelProfiles: { 'model-a': model('model-a', 'initial-model') },
        patches: {
          future: modelPatch('future', 'main', 3, model('patched', 'future-model')),
          unrelated: modelPatch('unrelated', 'inspect', 2, model('patched', 'other-purpose-model')),
          latest: modelPatch('latest', 'main', 2, model('patched', 'patched-model')),
          older: modelPatch('older', 'main', 1, model('patched', 'older-model')),
        },
      }),
    );
    await act(async () => {});
    const writer = document.querySelector('[data-agent-id="write"]');
    expect(writer?.textContent).toContain('patched-model');
    expect(writer?.textContent).not.toContain('future-model');
    expect(writer?.textContent).not.toContain('other-purpose-model');
  });

  it('counts two actual models when one profile was changed between executions', async () => {
    renderCanvas(
      projectionWith({
        executions: {
          old: execution('old', 'write', { configRevision: 0 }),
          next: execution('next', 'write', { configRevision: 1 }),
        },
        executionOrder: ['old', 'next'],
        modelProfiles: { 'model-a': model('model-a', 'first-model') },
        patches: { change: modelPatch('change', 'main', 1, model('model-a', 'second-model')) },
      }),
    );
    await act(async () => {});
    const writer = document.querySelector('[data-agent-id="write"]');
    expect(writer?.textContent).toContain('2 models');
    expect(writer?.textContent).not.toContain('first-model');
  });

  it('deduplicates profiles resolved to the same provider and actual model', async () => {
    renderCanvas(
      projectionWith({
        executions: {
          a: execution('a', 'write', { modelProfile: 'profile-a' }),
          b: execution('b', 'write', { modelProfile: 'profile-b' }),
        },
        executionOrder: ['a', 'b'],
        modelProfiles: {
          'profile-a': model('profile-a', 'same-model'),
          'profile-b': model('profile-b', 'same-model'),
        },
      }),
    );
    await act(async () => {});
    const writer = document.querySelector('[data-agent-id="write"]');
    expect(writer?.textContent).toContain('same-model');
    expect(writer?.textContent).not.toContain('2 models');
  });

  it('uses a model call revision when resolving its observed profile', async () => {
    renderCanvas(
      projectionWith({
        executions: {
          writer: execution('writer', 'write', { configRevision: 0, modelCallIds: ['call'] }),
        },
        executionOrder: ['writer'],
        modelProfiles: { 'model-a': model('model-a', 'before-model') },
        patches: { change: modelPatch('change', 'main', 1, model('model-a', 'called-model')) },
        modelCalls: {
          call: {
            modelCallId: 'call',
            executionId: 'writer',
            contextSnapshotId: 'context',
            profile: 'model-a',
            configRevision: 1,
            directiveIds: [],
            inputArtifactVersionIds: [],
            finished: true,
            usage: null,
            rawUsage: null,
            certainty: null,
          },
        },
      }),
    );
    await act(async () => {});
    const writer = document.querySelector('[data-agent-id="write"]');
    expect(writer?.textContent).toContain('called-model');
    expect(writer?.textContent).not.toContain('before-model');
  });

  it('uses the OpenAI mark for an observed openai-codex provider', async () => {
    renderCanvas(
      projectionWith({
        executions: { writer: execution('writer', 'write') },
        executionOrder: ['writer'],
        modelProfiles: { 'model-a': model('model-a', 'recorded-model', 'openai-codex') },
      }),
    );
    await act(async () => {});
    const button = document.querySelector('[data-agent-id="write"] button');
    expect(button?.querySelector('svg[viewBox="0 0 24 24"]')).not.toBeNull();
  });

  it('draws a question only when its target execution is recorded', async () => {
    const question = {
      questionId: 'q',
      taskId: 'respond',
      senderExecutionId: 'writer',
      targetExecutionId: 'responder',
      body: 'Private',
      artifactRefs: [],
      deadline: '2026-11-07T00:00:00.000Z',
      status: 'open' as const,
      answer: null,
    };
    const writer = execution('writer', 'write', { status: 'waiting_message' });
    const projection = projectionWith({
      executions: { writer },
      executionOrder: ['writer'],
      questions: { q: question },
    });
    const { session } = renderCanvas(projection);
    await act(async () => {});
    expect(document.querySelectorAll('[data-agent-id]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-relation]')).toHaveLength(0);
    const responder = execution('responder', 'respond', {
      parentExecutionId: 'writer',
      purpose: 'reply',
      status: 'queued',
    });
    await act(async () =>
      session.setState({
        projection: {
          ...projection,
          executions: { writer, responder },
          executionOrder: ['writer', 'responder'],
        },
      }),
    );
    expect(document.querySelector('[data-agent-id="respond"] [data-run-status]')).toHaveAttribute(
      'data-run-status',
      'queued',
    );
    expect(document.querySelector('[data-source="write"][data-target="respond"]')).toBeTruthy();
  });

  it('says whether a waiting agent waits for an answer or an approval', async () => {
    const waiting = (executionId: string, nodeId: string) =>
      execution(executionId, nodeId, { status: 'waiting_approval' });
    const session = sessionStore({
      runId: 'run_canvas',
      projection: projectionWith({
        status: 'awaiting_user',
        executions: { asker: waiting('asker', 'write'), tool: waiting('tool', 'research') },
        executionOrder: ['asker', 'tool'],
        approvals: {
          approval_tool: {
            approvalId: 'approval_tool',
            kind: 'user_action',
            subjectVersionIds: ['tool_body'],
            criteriaVersionId: null,
            status: 'pending',
            tool: {
              purpose: 'tool',
              executionId: 'tool',
              attemptNo: 1,
              toolCallId: 'tool_1',
              bodyRef: 'tool_body',
              fingerprint: 'f'.repeat(64),
              deadline: '2099-10-18T00:00:00.000Z',
            },
          },
        },
      }),
      events: [
        {
          schemaVersion: '0.1',
          eventId: 'event_ask',
          runId: 'run_canvas',
          runSeq: 1,
          recordedAt: '2026-10-18T00:00:00.000Z',
          actor: { kind: 'runtime', id: 'runtime' },
          causedByEventIds: [],
          type: 'user_input.requested',
          payload: {
            requestId: 'user_1',
            executionId: 'asker',
            attemptNo: 1,
            bodyRef: 'body_user',
            schemaHash: 'b'.repeat(64),
            deadline: '2099-10-18T00:01:00.000Z',
          },
        } as RunEvent,
      ],
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunCanvas session={session} selectedNodeId={null} onSelectNode={() => {}} />
      </IntlProvider>,
    );
    await act(async () => {});
    const label = (id: string) => document.querySelector(`[data-agent-id="${id}"]`)?.textContent;
    // An answer owed reads as the glossary's Waiting for you; an approval keeps its own word.
    expect(label('write')).toContain(messages.Canvas.nodeStatus.waiting);
    expect(label('write')).not.toContain('approval');
    expect(label('research')).toContain(messages.Canvas.nodeStatus.waiting_approval);
    expect(label('research')).not.toContain(messages.Canvas.nodeStatus.waiting);
  });

  it('shows an empty state when no agent work was observed', async () => {
    renderCanvas(projectionWith({}));
    await act(async () => {});
    expect(document.querySelectorAll('[data-agent-id]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-relation]')).toHaveLength(0);
  });

  it('is read-only: nodes cannot be dragged and ports cannot be connected', async () => {
    renderCanvas(
      projectionWith({
        executions: { writer: execution('writer', 'write') },
        executionOrder: ['writer'],
      }),
    );
    await act(async () => {});
    expect(document.querySelectorAll('[data-agent-id]')).toHaveLength(1);
    expect(document.querySelector('.react-flow')).toBeNull();
    expect(document.querySelectorAll('[draggable="true"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-handleid]')).toHaveLength(0);
  });

  it('draws the kit stage: centre-to-centre edges, elbows from the lead, parallel opposite lines', async () => {
    const root = execution('root', 'research');
    const helper = execution('helper', 'helper', { parentExecutionId: 'root' });
    const writer = execution('writer', 'write', { parentExecutionId: 'root' });
    renderCanvas(
      projectionWith({
        status: 'succeeded',
        executions: { root, helper, writer },
        executionOrder: ['root', 'helper', 'writer'],
        questions: {
          q: {
            questionId: 'q',
            taskId: 'task_answer',
            senderExecutionId: 'helper',
            targetExecutionId: 'writer',

            body: 'Private',
            artifactRefs: [],
            deadline: '2026-11-07T00:00:00.000Z',
            status: 'answered',
            answer: { responderExecutionId: 'writer', body: 'Private', evidenceRefs: [] },
          },
        },
      }),
    );
    await act(async () => {});
    const edge = (source: string, target: string) =>
      document.querySelector<SVGPathElement>(
        `path[data-relation][data-source="${source}"][data-target="${target}"]`,
      );
    const center = (id: string) => {
      const match = /translate\((-?[\d.]+)px(?:, (-?[\d.]+)px)?\)/.exec(
        document.querySelector<HTMLElement>(`[data-agent-id="${id}"]`)?.style.transform ?? '',
      );
      if (!match) throw new Error(`Missing ${id} position`);
      return { x: Number(match[1]), y: Number(match[2] ?? 0) };
    };
    // Edges leave the lead vertically and turn with a rounded corner.
    for (const target of ['helper', 'write']) {
      const d = edge('research', target)?.getAttribute('d') ?? '';
      expect(d).toMatch(/Q/);
      const [x, y] = d.slice(1).split(/[ L]/).map(Number);
      expect(Math.abs((x ?? 0) - center('research').x)).toBeLessThanOrEqual(8);
      expect(y).toBeCloseTo(center('research').y, 0);
    }
    // A question and its answer between the same pair do not paint over each other.
    const ask = edge('helper', 'write')?.getAttribute('d');
    const answer = edge('write', 'helper')?.getAttribute('d');
    expect(ask && answer).toBeTruthy();
    expect(answer).not.toEqual(ask);
    const start = (d: string) => d.slice(1).split(/[ L]/).slice(0, 2).map(Number);
    expect(start(answer ?? '')).not.toEqual(start(ask ?? '').reverse());
    // No ports, handles or arrowheads.
    expect(document.querySelectorAll('marker, [data-handleid]')).toHaveLength(0);
  });

  it("leaves the mark of a relation between an agent's own executions where its loop turns", async () => {
    const live = projectionWith({
      executions: {
        writer: execution('writer', 'write'),
        again: execution('again', 'write', { parentExecutionId: 'writer' }),
      },
      executionOrder: ['writer', 'again'],
    });
    renderCanvas(live);
    await act(async () => {});
    const loop = document.querySelector(
      'path[data-relation][data-source="write"][data-target="write"]',
    );
    expect(loop).not.toBeNull();
    const at = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(
      loop?.parentElement?.querySelector('[data-direction-marker]')?.getAttribute('transform') ??
        '',
    );
    const curve =
      loop
        ?.getAttribute('d')
        ?.match(/-?[\d.]+/g)
        ?.map(Number) ?? [];
    expect(curve).toHaveLength(8);
    const midpoint = (axis: 0 | 1) =>
      curve.reduce((sum, value, index) => {
        if (index % 2 !== axis) return sum;
        const weight = index < 2 || index >= 6 ? 1 : 3;
        return sum + (value * weight) / 8;
      }, 0);
    expect(midpoint(1)).toBeLessThan(Number(curve[1]));
    expect(Math.hypot(Number(at?.[1]) - midpoint(0), Number(at?.[2]) - midpoint(1))).toBeLessThan(
      1,
    );
  });

  it('colours work in progress and stops moving finished or failed relations', async () => {
    const root = execution('root', 'research', { status: 'active' });
    const helper = execution('helper', 'helper', { parentExecutionId: 'root', status: 'active' });
    const writer = execution('writer', 'write', { parentExecutionId: 'root' });
    const reviewer = execution('reviewer', 'review', {
      parentExecutionId: 'root',
      status: 'failed',
    });
    const question = {
      questionId: 'q',
      taskId: 'respond',
      senderExecutionId: 'writer',
      targetExecutionId: 'responder',
      body: 'Private',
      artifactRefs: [],
      deadline: '2026-11-07T00:00:00.000Z',
      status: 'open' as const,
      answer: null,
    };
    const live = projectionWith({
      executions: {
        root,
        helper,
        writer,
        reviewer,
        responder: execution('responder', 'respond', {
          parentExecutionId: 'writer',
          purpose: 'reply',
        }),
      },
      executionOrder: ['root', 'helper', 'writer', 'reviewer', 'responder'],
      questions: { q: question },
      artifacts: {
        notes: {
          artifactVersionId: 'notes',
          artifactId: 'notes',
          version: 1,
          parentVersionId: null,
          name: 'Notes',
          contract: 'notes',
          contentHash: 'hash',
          byteLength: 5,
          authorExecutionId: 'writer',
          modelCallId: null,
          contextSnapshotId: null,
          submitted: true,
          configRevision: 0,
          criteriaVersionId: null,
          inputArtifactVersionIds: [],
          bodyAvailable: false,
        },
      },
      modelCalls: {
        call: {
          modelCallId: 'call',
          executionId: 'root',
          contextSnapshotId: 'context',
          profile: 'model-a',
          configRevision: 0,
          directiveIds: [],
          inputArtifactVersionIds: ['notes'],
          finished: false,
          usage: null,
          rawUsage: null,
          certainty: null,
        },
      },
    });
    const harness = renderCanvas(live);
    await act(async () => {});
    const path = (source: string, target: string) =>
      document.querySelector(
        `path[data-relation][data-source="${source}"][data-target="${target}"]`,
      );
    const state = (source: string, target: string) =>
      path(source, target)?.getAttribute('data-relation-state');
    expect(state('research', 'helper')).toBe('call');
    expect(state('write', 'research')).toBe('data');
    expect(state('write', 'respond')).toBe('ask');
    expect(state('research', 'review')).toBe('failed');
    expect(state('research', 'write')).toBe('settled');
    expect(path('research', 'helper')?.getAttribute('stroke')).toBe('var(--emphasis)');
    expect(path('write', 'research')?.getAttribute('stroke')).toBe('var(--success)');
    expect(path('write', 'respond')?.getAttribute('stroke')).toBe('var(--warning)');
    expect(path('research', 'review')?.getAttribute('stroke')).toBe('var(--destructive)');
    expect(document.querySelectorAll('path.flow-dash')).toHaveLength(3);
    expect(path('research', 'write')?.classList.contains('flow-dash')).toBe(false);
    expect(path('research', 'review')?.classList.contains('flow-dash')).toBe(false);
    // Reduced motion stops the flow, so each line also carries a direction mark.
    expect(document.querySelectorAll('[data-direction-marker]')).toHaveLength(
      document.querySelectorAll('path[data-relation]').length,
    );
    const markOf = (source: string, target: string) => {
      const at = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(
        path(source, target)
          ?.parentElement?.querySelector('[data-direction-marker]')
          ?.getAttribute('transform') ?? '',
      );
      return { x: Number(at?.[1]), y: Number(at?.[2]) };
    };
    const [out, home] = [markOf('research', 'write'), markOf('write', 'research')];
    expect(Math.hypot(out.x - home.x, out.y - home.y)).toBeGreaterThanOrEqual(16);
    const legend = () =>
      [...screen.getByRole('list', { name: 'Observed relationships' }).children].map(
        (item) => item.textContent,
      );
    expect(legend()).toEqual(['Call', 'Data', 'Waiting for a reply', 'Failed', 'Completed']);
    await act(async () =>
      harness.session.setState({ projection: { ...live, status: 'cancelled' } }),
    );
    expect(document.querySelectorAll('path.flow-dash')).toHaveLength(0);
    expect(state('research', 'helper')).toBe('settled');
    expect(state('research', 'review')).toBe('failed');
    expect(legend()).toEqual(['Failed', 'Completed']);
    // An ended run whose relations all finished has one state: the lines say it, no legend.
    await act(async () =>
      harness.session.setState({
        projection: {
          ...live,
          status: 'succeeded',
          executions: { ...live.executions, reviewer: { ...reviewer, status: 'succeeded' } },
        },
      }),
    );
    expect(state('research', 'review')).toBe('settled');
    expect(screen.queryByRole('list', { name: 'Observed relationships' })).toBeNull();
  });

  it('labels the selected agent relations with kind, count and direction', async () => {
    const root = execution('root', 'research');
    const helper = execution('helper', 'helper', { parentExecutionId: 'root' });
    const projection = projectionWith({
      executions: { root, helper },
      executionOrder: ['root', 'helper'],
    });
    const session = sessionStore({ runId: 'run_canvas', projection });
    const canvas = (selectedNodeId: string | null) => (
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <RunCanvas session={session} selectedNodeId={selectedNodeId} onSelectNode={() => {}} />
      </IntlProvider>
    );
    const view = render(canvas(null));
    await act(async () => {});
    expect(document.querySelectorAll('[data-relation-label]')).toHaveLength(0);
    view.rerender(canvas('helper'));
    const label = document.querySelector('[data-relation-label]');
    expect(label?.textContent).toContain('Delegation 1');
    expect(label?.querySelector('[data-direction]')).not.toBeNull();
  });

  it('pans and zooms the stage without moving agents, and fits only on request', async () => {
    renderCanvas(
      projectionWith({
        executions: { writer: execution('writer', 'write') },
        executionOrder: ['writer'],
      }),
    );
    await act(async () => {});
    const stage = () => document.querySelector<HTMLElement>('[data-graph-stage]');
    const node = () =>
      document.querySelector<HTMLElement>('[data-agent-id="write"]')?.style.transform;
    const initial = stage()?.style.transform;
    const position = node();
    expect(initial).toMatch(/scale\(/);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Zoom in' })));
    const zoomed = stage()?.style.transform;
    expect(zoomed).not.toEqual(initial);
    const pane = document.querySelector<HTMLElement>('[data-graph-pane]');
    if (!pane) throw new Error('Missing pane');
    await act(async () => {
      fireEvent.pointerDown(pane, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
      fireEvent.pointerMove(pane, { pointerId: 1, clientX: 160, clientY: 130 });
      fireEvent.pointerUp(pane, { pointerId: 1, clientX: 160, clientY: 130 });
    });
    expect(stage()?.style.transform).not.toEqual(zoomed);
    expect(node()).toEqual(position);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Fit view' })));
    expect(stage()?.style.transform).toEqual(initial);
  });

  it('run updates that leave node statuses alone do not re-render it', async () => {
    const harness = renderCanvas(
      projectionWith({
        executions: { writer: execution('writer', 'write') },
        executionOrder: ['writer'],
      }),
    );
    await act(async () => {});
    harness.reset();
    await act(async () => {
      for (let seq = 1; seq <= 300; seq++) {
        const current = harness.session.getState().projection ?? projectionWith({});
        harness.session.setState({
          projection: { ...current, lastSeq: seq },
          streams: { call_1: { text: `chunk ${seq}`, next: seq, broken: false } },
        });
      }
    });
    expect(harness.commits()).toBe(0);
  });

  it('does not rebuild relationships for streams alone, but updates them for a changed projection', async () => {
    const build = vi.spyOn(agentGraph, 'buildRunAgentGraph');
    try {
      const harness = renderCanvas(
        projectionWith({
          executions: { writer: execution('writer', 'write') },
          executionOrder: ['writer'],
        }),
      );
      await act(async () => {});
      build.mockClear();
      await act(async () => {
        for (let seq = 1; seq <= 300; seq++) {
          harness.session.setState({
            streams: { call_1: { text: `chunk ${seq}`, next: seq, broken: false } },
          });
        }
      });
      expect(build.mock.calls.length).toBe(0);
      const previous = harness.session.getState().projection;
      if (!previous) throw new Error('Missing projection');
      await act(async () => {
        harness.session.setState({
          projection: {
            ...previous,
            executions: {
              ...previous.executions,
              writer: execution('writer', 'write', { status: 'active' }),
            },
          },
        });
      });
      expect(build).toHaveBeenCalled();
      expect(document.querySelector('[data-agent-id="write"] [data-run-status]')).toHaveAttribute(
        'data-run-status',
        'active',
      );
      build.mockClear();
      await act(async () => {
        const projection = harness.session.getState().projection;
        if (!projection?.executions.writer) throw new Error('writer missing');
        harness.session.setState({
          projection: {
            ...projection,
            executions: { writer: { ...projection.executions.writer, name: 'Renamed writer' } },
          },
        });
      });
      expect(build.mock.calls.length).toBeGreaterThan(0);
      expect(document.querySelector('[data-agent-id="write"]')?.textContent).toContain(
        'Renamed writer',
      );
    } finally {
      build.mockRestore();
    }
  });
});

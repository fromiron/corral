import type { RunEvent } from '@corral/contracts';
import {
  Coordinator,
  InProcessTransport,
  type RunProjection,
  waitForProjection,
} from '@corral/core';
import {
  collaborationCorral,
  FakeClock,
  ScriptedAgentAdapter,
  SequentialIdFactory,
} from '@corral/testkit';
import { render, screen } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it } from 'vitest';
import { EventText, RunReason } from '../src/components/RunText.tsx';
import { UsageInspector } from '../src/components/UsageInspector.tsx';
import messages from '../src/messages/en.json' with { type: 'json' };
import { decisionRunStatus } from '../src/run/selectors.ts';
import { projectionWith, researchTeamDraft, sessionStore } from '../src/stories/fixtures.tsx';

// Readable run views (roadmap UX-A4): sentences instead of event names and reason codes.

const intl = (node: React.ReactNode) =>
  render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      {node}
    </IntlProvider>,
  );

async function collaborationEvents() {
  const transport = new InProcessTransport(
    new Coordinator({
      clock: new FakeClock(),
      ids: new SequentialIdFactory(),
      agents: new ScriptedAgentAdapter({ turns: 1 }),
    }),
  );
  const definition = collaborationCorral();
  const { runId } = await transport.startRun({
    schemaVersion: '0.1',
    commandId: 'cmd',
    definition,
    mode: 'mock',
  });
  if (!runId) throw new Error('no run');
  const events: RunEvent[] = [];
  transport.subscribe(runId, 0, { onEvent: (e) => events.push(e) });
  const projection = await waitForProjection(transport, runId, (p) => p.status === 'succeeded');
  for (let i = 0; i < 100; i++) await Promise.resolve();
  const labelOf = (executionId: string | undefined) => {
    const nodeId = executionId ? projection.executions[executionId]?.nodeId : undefined;
    return definition.nodes.find((n) => n.id === nodeId)?.label ?? nodeId ?? '';
  };
  return { events, labelOf, definition };
}

describe('event sentences (UX-A4)', () => {
  it('describes what happened in words, naming the node, not the event type', async () => {
    const { events, labelOf, definition } = await collaborationEvents();
    const text = (type: RunEvent['type']) => {
      const event = events.find((e) => e.type === type);
      if (!event) throw new Error(`no ${type}`);
      const view = intl(
        <EventText
          event={event}
          labelOf={labelOf}
          nodeLabel={(id) => definition.nodes.find((n) => n.id === id)?.label ?? id}
        />,
      );
      const out = view.container.textContent ?? '';
      view.unmount();
      return out;
    };
    expect(text('run.started')).toBe('Run started (simulated agents)');
    expect(text('execution.created')).toBe('Research started');
    expect(text('message.question_created')).toBe('Writer asked Source Responder');
    expect(text('artifact.version_created')).toMatch(/^Research Helper wrote notes-part v1$/);
    expect(text('output.finalized')).toBe('Final output ready');
    expect(text('tool.requested')).toMatch(/^Research called spawn_subagents$/);
  });

  it('an approval the runtime closed is not written as the person rejecting it', () => {
    const resolved = (
      actor: 'user' | 'runtime',
      decision: 'approve' | 'reject',
      reason = 'execution_ended',
    ) => {
      const event = {
        type: 'approval.resolved',
        runSeq: 1,
        actor: { kind: actor, id: actor === 'user' ? 'local_user' : 'coordinator' },
        payload: {
          approvalId: 'appr_1',
          decision,
          actor: actor === 'user' ? 'local_user' : 'coordinator',
          subjectVersionIds: ['v1'],
          ...(actor === 'runtime' ? { reason } : {}),
        },
      } as unknown as RunEvent;
      const view = intl(<EventText event={event} labelOf={() => ''} nodeLabel={(id) => id} />);
      const out = view.container.textContent ?? '';
      view.unmount();
      return out;
    };
    expect(resolved('runtime', 'reject')).toBe('Closed without a decision');
    expect(resolved('user', 'reject')).toBe('You rejected');
    expect(resolved('user', 'approve')).toBe('You approved');
    // A call the person allowed for the run passes others like it: still the person's approval.
    expect(resolved('runtime', 'approve', 'allowed_for_run')).toBe('You approved');
  });

  it('a refused call says why in words; a reason without words is shown as it is', () => {
    const refused = (reason: string) => {
      const event = {
        type: 'tool.blocked',
        runSeq: 1,
        payload: { toolCallId: 'tool_1', reason, errorCode: 'CAPABILITY_DENIED' },
      } as unknown as RunEvent;
      const view = intl(<EventText event={event} labelOf={() => ''} nodeLabel={(id) => id} />);
      const out = view.container.textContent ?? '';
      view.unmount();
      return out;
    };
    expect(refused('approval_declined')).toBe('Tool call refused: Declined by you');
    expect(refused('policy_denied')).toBe('Tool call refused: A rule blocked it');
    expect(refused('recorded later')).toBe('Tool call refused: recorded later');
  });

  it('an event without a sentence still shows its type, never an empty row', async () => {
    const event = {
      type: 'future.event',
      runSeq: 1,
      payload: {},
    } as unknown as RunEvent;
    const view = intl(<EventText event={event} labelOf={() => ''} nodeLabel={(id) => id} />);
    expect(view.container.textContent).toBe('future.event');
  });
});

describe('run status reasons (UX-A4)', () => {
  const reason = (code: string) => {
    const view = intl(
      <RunReason code={code} nodeLabel={(id) => (id === 'write' ? 'Writer' : id)} />,
    );
    const out = view.container.textContent;
    view.unmount();
    return out;
  };

  it('turns reason codes into sentences, with node labels', () => {
    expect(reason('validation_passed')).toBe('The Crew passed validation');
    expect(reason('output_finalized')).toBe('The final output was produced');
    expect(reason('approval_requested: user_action')).toBe('Waiting for your decision');
    expect(reason('execution_failed: write')).toBe('Writer failed');
    expect(reason('final_output_rejected')).toBe('You rejected the final output');
  });

  it('names the Loop and why it ran out when an exhausted Loop failed the run', () => {
    expect(reason('loop_exhausted: write cap_reached')).toBe(
      'Writer ran out of rounds: it reached its round limit',
    );
    expect(reason('loop_exhausted: write stalled')).toBe(
      'Writer ran out of rounds: it kept producing the same result',
    );
  });

  it('names why a review recipe stopped the run', () => {
    expect(reason('review_recipe:attempt_limit')).toBe('Generation attempt limit reached');
    expect(reason('review_recipe:repeated_output')).toBe('Candidate repeated without change');
    // A stop the catalog cannot name stays as recorded.
    expect(reason('review_recipe:something_new')).toBe('review_recipe:something_new');
  });

  it('names each transient interruption without claiming every cut was a server restart', () => {
    for (const code of ['provider_stream_cut', 'adapter_worker_lost', 'host_slot_lost'] as const) {
      expect(reason(code)).toBe(messages.InterruptedWork.triggers[code]);
    }
    const event = {
      type: 'run.interrupted',
      payload: { previousStatus: 'running', backendSessionId: 'fixture' },
    } as RunEvent;
    const view = intl(<EventText event={event} labelOf={() => ''} nodeLabel={(id) => id} />);
    expect(view.container.textContent).toBe('Run interrupted');
  });

  it('an unknown code is shown as it is', () => {
    expect(reason('something_new: x')).toBe('something_new: x');
  });
});

describe('usage cost (UX-A4)', () => {
  it('shows the estimated cost at list prices, or says a subscription covers it', () => {
    const { definition } = researchTeamDraft();
    const call = (profile: string) => ({
      modelCallId: `c_${profile}`,
      executionId: 'e',
      contextSnapshotId: 'x',
      profile,
      configRevision: 0,
      directiveIds: [],
      inputArtifactVersionIds: [],
      finished: true,
      usage: null,
      rawUsage: { input: 1_000_000, output: 250_000, cacheRead: 0, cacheWrite: 0 },
      certainty: 'reported' as const,
    });
    const render = (auth: 'api_key' | 'oauth') => {
      const session = sessionStore({
        runId: 'r',
        definition,
        projection: projectionWith({
          limits: definition.limits,
          modelProfiles: {
            'model-a': { profile: 'model-a', provider: 'openai', modelId: 'gpt-a', auth },
          },
          modelCalls: { c: call('model-a') },
        }),
      });
      const view = intl(
        <UsageInspector
          session={session}
          prices={() => ({ input: 2, output: 8, cacheRead: 0, cacheWrite: 0 })}
        />,
      );
      const text = screen.getByTestId('cost-estimate').textContent;
      view.unmount();
      return text;
    };
    expect(render('api_key')).toContain('$4.00');
    expect(render('oauth')).toContain('Included in your subscription');
  });
});

describe('decision and output node status (UX-A4)', () => {
  const team = researchTeamDraft().definition;
  const node = (id: string) => {
    const found = team.nodes.find((n) => n.id === id);
    if (!found) throw new Error(id);
    return found;
  };
  const iteration = (no: number, outcome: RunProjection['iterations'][string]['outcome']) => ({
    iterationId: `iter_${no}`,
    loopNodeId: 'review_loop',
    no,
    criteriaVersionId: 'c',
    parentIterationId: null,
    outcome,
  });

  it('a review decision counts its rounds; unattributed approvals stay at Run level', () => {
    const p = projectionWith({
      iterations: { iter_1: iteration(1, 'revise'), iter_2: iteration(2, 'pass') },
      loopIterations: { review_loop: ['iter_1', 'iter_2'] },
      approvals: {
        a1: {
          approvalId: 'a1',
          kind: 'user_action',
          subjectVersionIds: ['v'],
          criteriaVersionId: 'c',
          status: 'approved',
        },
        a2: {
          approvalId: 'a2',
          kind: 'final_output',
          subjectVersionIds: ['v'],
          criteriaVersionId: 'c',
          status: 'pending',
        },
      },
    });
    expect(decisionRunStatus(p, node('review_decision'))).toEqual({ status: 'done', count: 2 });
    expect(decisionRunStatus(p, node('approval'))).toEqual({ status: 'idle', count: 0 });
    expect(decisionRunStatus(p, node('output'))).toEqual({ status: 'idle', count: 0 });
  });

  it('an unowned rejection does not fail a node and a round in progress is not done', () => {
    const p = projectionWith({
      iterations: { iter_1: iteration(1, null) },
      loopIterations: { review_loop: ['iter_1'] },
      approvals: {
        a1: {
          approvalId: 'a1',
          kind: 'user_action',
          subjectVersionIds: ['v'],
          criteriaVersionId: 'c',
          status: 'rejected',
        },
      },
    });
    expect(decisionRunStatus(p, node('review_decision'))).toEqual({ status: 'idle', count: 0 });
    expect(decisionRunStatus(p, node('approval'))).toEqual({ status: 'idle', count: 0 });
    expect(decisionRunStatus(projectionWith({}), node('output'))).toEqual({
      status: 'idle',
      count: 0,
    });
  });
});

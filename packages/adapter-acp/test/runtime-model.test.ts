import { assert, describe, it } from 'vitest';
import { acpPermissionPolicy } from '../src/client-policy.ts';
import {
  makeAcpUnreadToolCalls,
  mergeToolCallState,
  parsePermissionRequest,
  parseSessionModeState,
  parseSessionUpdateEvent,
  readOnlyModeId,
  withTrackedChangedPaths,
  withTrackedPermissionToolCall,
  withUnknownChangedPaths,
} from '../src/runtime-model.ts';

const update = (body: Record<string, unknown>) =>
  parseSessionUpdateEvent({ sessionId: 'session-1', update: body });
const toolCallOf = (body: Record<string, unknown>) => {
  const event = update(body).events[0];
  assert(event?._tag === 'ToolCallUpdated');
  return event.toolCall;
};

describe('parseSessionModeState', () => {
  it('parses session mode state from session setup responses', () => {
    const modes = parseSessionModeState({
      modes: {
        currentModeId: ' code ',
        availableModes: [
          { id: ' ask ', name: ' Ask ', description: ' Request permission ' },
          { id: 'read-only', name: 'Read only', description: null },
          { id: ' ', name: 'Blank' },
        ],
      },
    });
    assert.deepStrictEqual(modes, {
      currentModeId: 'code',
      availableModes: [
        { id: 'ask', name: 'Ask', description: 'Request permission' },
        { id: 'read-only', name: 'Read only' },
      ],
    });
    assert.equal(readOnlyModeId(modes), 'read-only');
    assert.isUndefined(readOnlyModeId(parseSessionModeState({ modes: { currentModeId: 7 } })));
  });

  it('reads modes from a mode config option when the response has no mode state', () => {
    const modes = parseSessionModeState({
      configOptions: [
        {
          id: 'mode',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default' },
            { group: 'more', options: [{ value: 'plan', name: 'Plan' }] },
          ],
        },
      ],
    });
    assert.deepStrictEqual(
      modes?.availableModes.map((mode) => mode.id),
      ['default', 'plan'],
    );
    assert.equal(readOnlyModeId(modes), 'plan');
  });
});

describe('parseSessionUpdateEvent', () => {
  it('projects tool call updates into the command, the paths and the status', () => {
    assert.deepStrictEqual(
      toolCallOf({
        sessionUpdate: 'tool_call',
        toolCallId: 'call-1',
        kind: 'execute',
        title: 'Run `pnpm test`',
      }),
      {
        toolCallId: 'call-1',
        kind: 'execute',
        title: 'Run `pnpm test`',
        status: 'pending',
        command: 'pnpm test',
      },
    );
    assert.deepStrictEqual(
      toolCallOf({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-2',
        kind: 'edit',
        status: 'in_progress',
        rawInput: { file_path: 'src/a.ts' },
        content: [{ type: 'diff', path: 'src/b.ts', newText: '' }],
      }),
      {
        toolCallId: 'call-2',
        kind: 'edit',
        status: 'inProgress',
        rawInput: { file_path: 'src/a.ts' },
        changedPaths: ['src/b.ts', 'src/a.ts'],
      },
    );
  });

  it('ends a tool call that ACP reports as cancelled', () => {
    assert.equal(
      toolCallOf({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'cancelled' })
        .status,
      'failed',
    );
  });

  it('reads message text and keeps thought text out', () => {
    assert.deepStrictEqual(
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } })
        .events,
      [{ _tag: 'ContentDelta', text: 'Done.' }],
    );
    assert.deepStrictEqual(
      update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'secret' } })
        .events,
      [{ _tag: 'ThoughtDelta' }],
    );
  });

  it('names an unknown update and marks a broken tool update unread, without throwing', () => {
    assert.deepStrictEqual(update({ sessionUpdate: '_vendor_progress', value: 1 }).events, [
      { _tag: 'UnknownUpdate', updateType: '_vendor_progress' },
    ]);
    assert.deepStrictEqual(
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', locations: 'src/a.ts' }),
      { unread: { sessionId: 'session-1', toolCallId: 'call-1' }, events: [] },
    );
    assert.deepStrictEqual(update({ sessionUpdate: 'tool_call_update', toolCallId: 7 }), {
      unread: { sessionId: 'session-1' },
      events: [],
    });
    assert.deepStrictEqual(parseSessionUpdateEvent(null), { unread: {}, events: [] });
    assert.deepStrictEqual(parseSessionUpdateEvent({ update: 'text' }), {
      unread: {},
      events: [],
    });
  });
});

describe('permission requests', () => {
  const cwd = process.cwd();

  it('keeps permission request parsing compatible with loose payloads', () => {
    assert.deepStrictEqual(
      parsePermissionRequest({
        toolCall: {
          toolCallId: 'call-1',
          kind: 'execute',
          rawInput: { command: ['git', ' status '] },
        },
      }),
      {
        kind: 'execute',
        command: 'git  status ',
        toolCall: {
          toolCallId: 'call-1',
          kind: 'execute',
          status: 'pending',
          command: 'git status',
          rawInput: { command: ['git', ' status '] },
        },
      },
    );
    assert.deepStrictEqual(parsePermissionRequest({ toolCall: {} }), { kind: 'unknown' });
  });

  it("keeps an explicit request kind over the tracked tool call's kind", () => {
    const tracked = toolCallOf({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      kind: 'execute',
      rawInput: { command: 'rm -rf build' },
    });
    const idOnly = withTrackedPermissionToolCall({ toolCall: { toolCallId: 'call-1' } }, tracked);
    assert.equal(parsePermissionRequest(idOnly).kind, 'execute');
    assert.equal(parsePermissionRequest(idOnly).command, 'rm -rf build');
    const explicit = withTrackedPermissionToolCall(
      { toolCall: { toolCallId: 'call-1', kind: 'edit' } },
      tracked,
    );
    assert.equal(parsePermissionRequest(explicit).kind, 'edit');
  });

  it("gives an id-only request every path its tool call's notifications named", () => {
    const outside = '/outside/file.ts';
    let tracked = toolCallOf({
      sessionUpdate: 'tool_call',
      toolCallId: 'call-1',
      kind: 'edit',
      locations: [{ path: outside }],
    });
    tracked = mergeToolCallState(
      tracked,
      toolCallOf({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        locations: [{ path: 'src/a.ts' }],
      }),
    );
    assert.deepStrictEqual(tracked.changedPaths, [outside, 'src/a.ts']);
    const request = withTrackedChangedPaths(
      { toolCall: { toolCallId: 'call-1', kind: 'edit', locations: [{ path: 'src/a.ts' }] } },
      tracked,
    );
    assert.equal(acpPermissionPolicy(cwd, request.toolCall)('accept_edits'), 'ask');
    assert.equal(
      acpPermissionPolicy(cwd, {
        kind: 'edit',
        locations: [{ path: 'src/a.ts' }],
      })('accept_edits'),
      'allow',
    );
  });

  it('makes the paths of a tool call with a dropped notification unknown', () => {
    const unread = makeAcpUnreadToolCalls();
    unread.add({ sessionId: 'session-1', toolCallId: 'call-1' }, []);
    unread.add({ sessionId: 'session-1' }, ['call-2']);
    assert.isTrue(unread.has('session-1', 'call-1'));
    assert.isTrue(unread.has('session-1', 'call-2'));
    assert.isFalse(unread.has('session-1', 'call-3'));
    assert.isFalse(unread.has('session-2', 'call-1'));
    const request = withTrackedChangedPaths(
      { toolCall: { toolCallId: 'call-1', kind: 'edit', locations: [{ path: 'src/a.ts' }] } },
      withUnknownChangedPaths(undefined, 'call-1'),
    );
    assert.equal(acpPermissionPolicy(cwd, request.toolCall)('accept_edits'), 'ask');
  });
});

it('preserves public ACP progress without promoting malformed tasks to a plan', () => {
  const entries = [
    { content: 'Read tests', status: 'completed', priority: 'high' },
    { content: 'Check edits', status: 'in_progress', priority: 'medium' },
  ];
  assert.deepEqual(update({ sessionUpdate: 'plan', entries }).events, [
    {
      _tag: 'PlanUpdated',
      items: [
        { title: 'Read tests', status: 'completed' },
        { title: 'Check edits', status: 'in_progress' },
      ],
    },
  ]);
  for (const entry of [
    { content: '', status: 'completed' },
    { content: 'Test', status: 'invented' },
  ]) {
    assert.deepEqual(update({ sessionUpdate: 'plan', entries: [entry] }).events, []);
  }
});

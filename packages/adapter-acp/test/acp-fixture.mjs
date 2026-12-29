#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const caps = (process.env.ACP_FIXTURE_CAPS ?? '').split(',');
const modeIds = (process.env.ACP_FIXTURE_MODES ?? '').split(',').filter(Boolean);
const log = (entry) => {
  if (process.env.ACP_FIXTURE_LOG)
    appendFileSync(process.env.ACP_FIXTURE_LOG, `${JSON.stringify(entry)}\n`);
};
const imageFacts = (prompt) =>
  prompt
    .filter((block) => block.type === 'image')
    .map(({ mimeType, data }) => ({
      mimeType,
      sha256: createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex'),
    }));
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const waiting = new Map();
let nextId = 0;
let sessions = 0;
let version = 1;
let cancel = () => {};
const ask = (method, params) =>
  new Promise((resolve) => {
    const id = `agent-${++nextId}`;
    waiting.set(id, resolve);
    send({ id, method, params });
  });
const update = (sessionId, body) =>
  send({ method: 'session/update', params: { sessionId, update: body } });
const say = (sessionId, text) =>
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const selected = {};
const settings = () =>
  [
    ['model', 'model'],
    ['effort', 'thought_level'],
    ['thinking', 'thinking'],
    ['access', 'mode'],
  ].map(([id, category]) => ({
    id,
    category,
    name: id,
    type: 'select',
    currentValue: selected[id] ?? 'default',
    options: [
      { value: 'default', name: 'Default' },
      ...(id === 'thinking' ? [{ value: 'medium', name: 'Medium' }] : []),
      { value: 'high', name: 'High' },
    ],
  }));
const modes = () =>
  modeIds.length
    ? {
        modes: {
          currentModeId: 'default',
          availableModes: [
            { id: 'default', name: 'Default' },
            ...modeIds.map((id) => ({ id, name: id })),
          ],
        },
      }
    : {};
const permissionOptions = (always) => [
  { optionId: 'a1', name: 'Allow', kind: 'allow_once' },
  ...(always ? [{ optionId: 'aa', name: 'Always', kind: 'allow_always' }] : []),
  { optionId: 'r1', name: 'Reject', kind: 'reject_once' },
];

function claudeTool(sessionId, id, toolName, parentToolUseId, rawInput = {}, status = 'pending') {
  update(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId: id,
    kind: 'other',
    title: 'Private task title',
    _meta: { claudeCode: { toolName, parentToolUseId } },
    rawInput,
    status,
  });
}

function nestedCalls(root) {
  const finish = (toolCallId, status = 'completed') =>
    update(root, { sessionUpdate: 'tool_call_update', toolCallId, status });
  claudeTool(root, 'denied-private', 'Agent', null);
  finish('denied-private', 'failed');
  claudeTool(root, 'worker-private', 'Agent', null);
  claudeTool(root, 'inline', 'Skill', 'worker-private');
  finish('inline');
  claudeTool(root, 'fork-private', 'Skill', 'worker-private', { skill: 'private-skill' });
  claudeTool(root, 'msg-a', 'SendMessage', 'fork-private', {
    to: 'main',
    message: 'Private content',
  });
  finish('msg-a');
  finish('msg-a');
  claudeTool(root, 'msg-b', 'SendMessage', 'fork-private');
  update(root, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'msg-b',
    rawInput: { to: 'main' },
  });
  finish('msg-b');
  claudeTool(root, 'failed', 'SendMessage', 'fork-private', { to: 'main' });
  finish('failed', 'failed');
  finish('failed');
  claudeTool(root, 'cancelled', 'SendMessage', 'fork-private', { to: 'main' });
  finish('cancelled', 'cancelled');
  finish('cancelled');
  claudeTool(root, 'unknown', 'SendMessage', 'fork-private', { to: 'unknown' });
  finish('unknown');
  claudeTool(root, 'not-a-child', 'Agent', 'unrelated');
  finish('fork-private');
  finish('worker-private');
}

function grokCalls(root) {
  const spawn = { name: 'spawn_subagent', kind: 'task', namespace: 'grok_build' };
  for (const toolCallId of ['lookup', 'refused', 'queued', 'confirmed']) {
    const info =
      toolCallId === 'lookup' ? { ...spawn, name: 'search_tool', kind: 'search_tool' } : spawn;
    const meta = { 'x.ai/tool': info };
    update(root, { sessionUpdate: 'tool_call', toolCallId, title: 'spawn_subagent', _meta: meta });
    update(root, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      _meta: meta,
      kind: 'other',
      rawInput: { variant: 'Task', prompt: 'private' },
    });
    const refused = toolCallId === 'refused';
    update(root, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      kind: 'other',
      _meta: refused ? { ...meta, toolNotRun: true } : meta,
      status: refused ? 'failed' : 'completed',
      rawOutput:
        toolCallId === 'confirmed'
          ? { type: 'SubagentCompleted', subagent_id: 'private-ref', output: 'Private content' }
          : { type: 'Other' },
    });
  }
}

function nestedSessions(root, many) {
  const branch = (owner, sessionId) =>
    update(owner, {
      sessionUpdate: 'subagent_update',
      sessionId,
      title: 'Private task title',
      state: { state: 'running' },
    });
  branch(root, 'child');
  branch('child', 'fork-private');
  update('fork-private', {
    sessionUpdate: 'user_message',
    messageId: 'private-task',
    content: [{ type: 'text', text: 'Check the release notes.' }],
  });
  branch('unrelated', 'orphan');
  branch(root, 'sibling');
  branch('sibling', 'fork-private');
  const tool = (sessionId, toolCallId, toolName, more) =>
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      _meta: { claudeCode: { toolName } },
      status: 'completed',
      ...more,
    });
  tool('child', 'fork', 'Skill', { content: [{ type: 'session', sessionId: 'fork-private' }] });
  const message = {
    sessionUpdate: 'session_message',
    senderSessionId: 'fork-private',
    recipientSessionId: root,
    content: [{ type: 'text', text: 'Private content' }],
  };
  const sent = { sessionUpdate: 'session_message', messageId: 'out' };
  update('fork-private', { ...sent, recipientSessionId: root });
  update('fork-private', {
    sessionUpdate: 'session_message_chunk',
    messageId: 'out',
    content: message.content[0],
  });
  update('fork-private', { ...sent, senderSessionId: 'fork-private' });
  update(root, { ...message, messageId: 'in' });
  update(root, { sessionUpdate: 'session_message', messageId: 'in', senderMessageId: 'out' });
  update('fork-private', { ...sent, recipientMessageId: 'in' });
  update(root, { ...message, messageId: 'in', senderMessageId: 'out' });
  update('child', { ...message, messageId: 'out', recipientSessionId: 'child' });
  update('child', { ...sent, senderSessionId: null });
  update(root, { ...message, messageId: 'other', senderSessionId: 'orphan' });
  update('sibling', { ...message, messageId: 'peer', recipientSessionId: 'sibling' });
  tool('fork-private', 'to-parent', 'SendMessage', {
    rawInput: { to: 'main', message: 'Private content' },
  });
  if (many) {
    branch('sibling', 'second-fork');
    const forward = (messageId, senderSessionId, recipientSessionId) =>
      update(senderSessionId, { ...message, messageId, senderSessionId, recipientSessionId });
    forward('direct', 'second-fork', root);
    forward('across', 'second-fork', 'fork-private');
    forward('reply', 'sibling', 'fork-private');
    forward('confirm', root, 'fork-private');
    forward('follow', 'child', 'second-fork');
    forward('inform', 'second-fork', 'sibling');
    state('second-fork', 'idle', { stopReason: 'end_turn' });
  }
  update('fork-private', {
    sessionUpdate: 'agent_message',
    messageId: 'answer',
    content: message.content,
  });
  state('fork-private', 'idle', { stopReason: 'end_turn' });
  update('child', {
    sessionUpdate: 'user_message',
    messageId: 'request',
    content: [{ type: 'text', text: 'Check the release build.' }],
  });
  update('child', {
    sessionUpdate: 'agent_message',
    messageId: 'draft',
    content: [{ type: 'text', text: many ? 'Partial report.\n'.repeat(300) : 'Partial report.' }],
  });
  state('child', 'idle', { stopReason: 'cancelled' });
  update('child', {
    sessionUpdate: 'agent_message',
    messageId: 'late',
    content: [{ type: 'text', text: 'After cancellation.' }],
  });
  tool('child', 'late-call', 'Read', { kind: 'read' });
  state('sibling', 'idle', { stopReason: 'error' });
}

async function prompt(sessionId, text) {
  let calls = 0;
  for (const line of text.split('\n')) {
    if (!line.startsWith('@')) continue;
    const [command, kind, ...rest] = line.slice(1).split(' ');
    const arg = rest.join(' ');
    if (command === 'say') say(sessionId, [kind, ...rest].join(' '));
    else if (command === 'nested') nestedCalls(sessionId);
    else if (command === 'grok') grokCalls(sessionId);
    else if (command === 'plan')
      update(sessionId, {
        sessionUpdate: 'plan',
        entries: [{ content: arg, status: kind, priority: 'high' }],
      });
    else if (command === 'stop') return kind;
    else if (command === 'thought')
      update(sessionId, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: [kind, ...rest].join(' ') },
      });
    else if (command === 'tool') {
      const toolCallId = `call-${++calls}`;
      const locations = arg ? [{ path: arg }] : undefined;
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId,
        kind,
        title: `${kind} tool`,
        rawInput: { secret: '/home/u/private' },
        locations,
      });
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' });
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: arg === 'fails' ? 'failed' : 'completed',
        rawOutput: { text: 'raw output' },
      });
    } else if (command === 'tool-open') {
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'quiet-tool',
        kind: 'read',
        title: 'Read',
        status: kind,
      });
    } else if (command === 'terminal-wait') {
      const opened = await ask('terminal/create', { sessionId, command: 'node' });
      await ask('terminal/wait_for_exit', { sessionId, terminalId: opened.result?.terminalId });
    } else if (command === 'permit-mcp') {
      const toolCallId = `call-${++calls}`;
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId,
        kind: 'execute',
        title: `${kind}: ${arg}`,
        status: 'in_progress',
        rawInput: { server: kind, tool: arg, arguments: {} },
      });
      const reply = await ask('session/request_permission', {
        sessionId,
        options: permissionOptions(true),
        toolCall: { toolCallId, kind: 'execute', status: 'pending' },
      });
      log({ event: 'permission', kind, arg, outcome: reply.result?.outcome });
    } else if (command === 'permit' || command === 'permit-once') {
      const toolCallId = `call-${++calls}`;
      const reply = await ask('session/request_permission', {
        sessionId,
        options: permissionOptions(command === 'permit'),
        toolCall: {
          toolCallId,
          kind: kind === 'none' ? undefined : kind,
          ...(kind === 'execute'
            ? {
                rawInput: {
                  [process.env.ACP_FIXTURE_NATIVE_COMMAND ? 'CommandLine' : 'command']: arg,
                },
              }
            : arg
              ? { locations: [{ path: arg }] }
              : {}),
        },
      });
      const outcome = reply.result?.outcome;
      log({ event: 'permission', kind, outcome });
      say(sessionId, `permission:${outcome?.optionId ?? outcome?.outcome};`);
    } else if (command === 'native-question') {
      const reply = await ask('session/request_permission', {
        sessionId,
        options: [
          { optionId: 'target: dev', name: 'Development', kind: 'allow_once' },
          { optionId: 'target: staging', name: 'Staging', kind: 'allow_once' },
        ],
        toolCall: {
          toolCallId: `interaction_${++calls}`,
          title: 'Which target should I use?',
        },
      });
      log({ event: 'native_question', outcome: reply.result?.outcome });
    } else if (command === 'elicit') {
      const reply = await ask('elicitation/create', {
        sessionId,
        mode: kind,
        message: 'Pick a database',
        ...(kind === 'url' ? { url: 'https://example.com/login', elicitationId: 'e1' } : {}),
        requestedSchema: {
          type: 'object',
          required: ['database'],
          properties: { database: { type: 'string', enum: ['postgres', 'sqlite'] } },
        },
      });
      log({ event: 'elicitation', result: reply.result });
      say(sessionId, `elicit:${JSON.stringify(reply.result)};`);
    } else if (command === 'unknown')
      update(sessionId, { sessionUpdate: '_vendor_progress', value: 1 });
    else if (command === 'broken') {
      update(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 7,
        locations: 'src/a.ts',
      });
      send({ method: 'session/update', params: 'not an object' });
    } else if (command === 'hang') {
      await new Promise((resolve) => {
        cancel = resolve;
      });
      return 'cancelled';
    } else if (command === 'deaf') await new Promise(() => {});
    else if (command === 'die') process.exit(1);
  }
  return 'end_turn';
}

const state = (sessionId, state, fields = {}) =>
  update(sessionId, { sessionUpdate: 'state_update', state, ...fields });

function v2Modes(currentValue) {
  return {
    configOptions: [
      {
        configId: 'agent-mode',
        type: 'select',
        category: 'mode',
        name: 'Mode',
        currentValue,
        options: [
          { value: 'default', name: 'Default' },
          { value: 'read-only', name: 'Read only' },
        ],
      },
    ],
  };
}

function inspectChild(root, long) {
  const child = 'worker-private';
  const block = (text) => ({ type: 'text', text });
  const reply = (session, messageId, text) =>
    update(session, { sessionUpdate: 'agent_message', messageId, content: [block(text)] });
  reply(child, 'too-soon', 'unlinked');
  update(root, {
    sessionUpdate: 'subagent_update',
    sessionId: child,
    title: 'private-title',
    state: { state: 'running' },
  });
  update(root, {
    sessionUpdate: 'session_message',
    senderSessionId: root,
    recipientSessionId: child,
    messageId: 'private-message',
    content: [block(long ? 'x'.repeat(4100) : 'Review the patch')],
  });
  reply(child, 'notice', 'draft');
  for (const text of long ? ['a'.repeat(4095), '🔍end'] : ['Ready ', 'for review'])
    update(child, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'result',
      content: block(text),
    });
  reply(child, 'notice', 'late edit to an earlier message');
  reply('stranger', 'result', 'unlinked');
  update(child, {
    sessionUpdate: 'tool_call',
    toolCallId: 'private-call',
    kind: 'read',
    status: 'in_progress',
    rawInput: { path: '/private/file' },
    title: 'private-title',
  });
  for (let i = 0; i < 2; i++)
    update(child, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'private-call',
      status: 'completed',
    });
  if (long)
    for (let i = 0; i < 40; i++)
      update(child, {
        sessionUpdate: 'tool_call',
        toolCallId: String(i),
        kind: 'edit',
        status: 'failed',
      });
  state(child, 'idle', { stopReason: 'end_turn', usage: { inputTokens: 987, outputTokens: 654 } });
  reply(child, 'late', 'after child ended');
}

async function v2Prompt(message) {
  const { sessionId, prompt } = message.params;
  const text = prompt.map((block) => block.text).join('');
  log({ event: 'prompt', sessionId, text, images: imageFacts(prompt) });
  const delayedAcknowledgement = text.includes('@v2-ack-late');
  const acknowledge = () => send({ id: message.id, result: { messageId: 'user-message' } });
  if (!delayedAcknowledgement) acknowledge();
  if (text.includes('@v2-die')) {
    setTimeout(() => process.exit(1), 25);
    return;
  }
  state(sessionId, 'idle', { stopReason: 'end_turn' });
  state(sessionId, 'running');
  state('another-session', 'idle', { stopReason: 'end_turn' });
  if (text.includes('@nested-sessions'))
    nestedSessions(sessionId, text.includes('@nested-sessions-many'));
  if (text.includes('@inspect-child')) inspectChild(sessionId, text.includes('@long'));
  if (text.includes('@inspect-address')) {
    const message = { sessionUpdate: 'session_message', messageId: 'assigned' };
    update(sessionId, { sessionUpdate: 'subagent_update', sessionId: 'recipient' });
    update(sessionId, { ...message, recipientSessionId: 'recipient' });
    update(sessionId, {
      ...message,
      sessionUpdate: 'session_message_chunk',
      content: { type: 'text', text: 'Audit changelog' },
    });
    update(sessionId, { ...message, senderSessionId: sessionId });
    if (text.includes('@cancel-recipient')) state('recipient', 'idle', { stopReason: 'cancelled' });
    if (text.includes('@withdraw')) {
      update(sessionId, { ...message, content: [{ type: 'text', text: 'withdrawn' }] });
      update(sessionId, { ...message, recipientSessionId: null });
    }
  }
  if (text.includes('@inspect-secrets')) {
    update(sessionId, {
      sessionUpdate: 'subagent_update',
      sessionId: 'secret-child',
      prompt: 'Check /home/fixture/private.js with token=very-secret-value',
      state: { state: 'running' },
    });
    update('secret-child', {
      sessionUpdate: 'agent_message',
      messageId: 'msg-secret',
      content: [{ type: 'text', text: 'Checked C:\\Users\\private\\file.txt with Bearer abc-123' }],
    });
  }
  if (text.includes('@stray-child')) {
    update(sessionId, {
      sessionUpdate: 'session_message_chunk',
      messageId: 'private-message',
      content: { type: 'text', text: 'stale instruction' },
    });
    for (const child of ['worker-private', 'replayed-worker'])
      update(child, {
        sessionUpdate: 'agent_message',
        messageId: 'stray',
        content: [{ type: 'text', text: 'stale answer' }],
      });
  }
  if (text.includes('@split-report')) {
    const incoming = { sessionUpdate: 'session_message', messageId: 'from-skill' };
    const outgoing = { sessionUpdate: 'session_message', messageId: 'to-main' };
    update(sessionId, { ...incoming, senderSessionId: 'fork-private' });
    update('fork-private', { ...outgoing, recipientSessionId: sessionId });
    update(sessionId, { ...incoming, recipientSessionId: sessionId, senderMessageId: 'to-main' });
    update('fork-private', { ...outgoing, senderSessionId: 'fork-private' });
    update(sessionId, { ...incoming, recipientSessionId: null });
  }
  if (text.includes('@report-again')) {
    state('fork-private', 'running');
    update(sessionId, {
      sessionUpdate: 'session_message',
      messageId: 'recent',
      senderSessionId: 'fork-private',
      recipientSessionId: sessionId,
    });
    state('fork-private', 'idle', { stopReason: 'end_turn' });
  }
  const content = (text) => ({ type: 'text', text });
  if (text.includes('@v2-permit')) {
    state(sessionId, 'requires_action');
    const reply = await ask('session/request_permission', {
      sessionId,
      title: 'Run checks?',
      options: permissionOptions(false),
      subject: { type: 'command', command: 'node --version', cwd: process.cwd() },
    });
    log({ event: 'permission', outcome: reply.result?.outcome });
    if (reply.result?.outcome?.outcome === 'cancelled') {
      state(sessionId, 'idle', { stopReason: 'cancelled' });
      return;
    }
  }
  state(sessionId, 'running');
  if (text.includes('@v2-edit-permission')) {
    const toolCallId = 'edit';
    update(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      kind: 'edit',
      locations: [{ path: 'in-workspace.txt' }],
      rawInput: { path: 'old.txt' },
    });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, rawInput: null });
    update(sessionId, {
      sessionUpdate: 'tool_call_content_chunk',
      toolCallId,
      content: { type: 'diff', path: '../outside.txt' },
    });
    await ask('session/request_permission', {
      sessionId,
      title: 'Approve file edit?',
      options: permissionOptions(false),
      subject: { type: 'tool_call', toolCall: { toolCallId } },
    });
  }
  if (text.includes('@v2-messages')) {
    const chunk = (messageId, text) =>
      update(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId,
        content: content(text),
      });
    const replace = (messageId, text) =>
      update(sessionId, { sessionUpdate: 'agent_message', messageId, content: [content(text)] });
    chunk('notice', 'Checking files.');
    chunk('answer', 'All checks');
    chunk('answer', ' passed.');
    replace('notice', 'Checked the files.');
    replace('answer', 'All checks passed.');
    if (text.includes('@v2-clear')) {
      update(sessionId, { sessionUpdate: 'agent_message', messageId: 'answer', content: null });
    }
  } else {
    update(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'answer',
      content: content('draft'),
    });
    update(sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'answer',
      content: [content('final answer')],
    });
  }
  state(sessionId, 'idle', {
    stopReason: text.includes('@v2-error')
      ? 'error'
      : (/@stop (\w+)/.exec(text)?.[1] ?? 'end_turn'),
    usage: text.includes('@v2-cache')
      ? {
          inputTokens: 37,
          cachedReadTokens: 120,
          cachedWriteTokens: 3,
          outputTokens: 9,
          thoughtTokens: 4,
          totalTokens: 169,
        }
      : text.includes('@v2-inclusive')
        ? { inputTokens: 160, cachedReadTokens: 120, outputTokens: 9, totalTokens: 169 }
        : { inputTokens: 3, outputTokens: 5 },
  });
  if (text.includes('@inspect-child')) {
    state('worker-private', 'running');
    update('worker-private', {
      sessionUpdate: 'agent_message',
      messageId: 'late',
      content: [content('after turn')],
    });
  }
  if (delayedAcknowledgement) acknowledge();
}
const handlers = {
  initialize: (params) => {
    if (params.protocolVersion === 2 && caps.includes('v2')) {
      version = 2;
      log({ event: 'initialize_v2', info: params.info, capabilities: params.capabilities });
      return {
        protocolVersion: 2,
        info: { name: 'fixture', version: '2.0.0' },
        capabilities: {
          session: {
            mcp: { stdio: {} },
            ...(caps.includes('images') ? { prompt: { image: {} } } : {}),
          },
        },
      };
    }
    log({ event: 'initialize', clientCapabilities: params.clientCapabilities });
    if (caps.includes('silent-start')) {
      if (caps.includes('ignore-eof')) setTimeout(() => process.exit(0), 10000);
      return new Promise(() => {});
    }
    return {
      protocolVersion: 1,
      agentInfo: { name: 'fixture', version: '1.0.0' },
      agentCapabilities: {
        loadSession: caps.includes('load'),
        promptCapabilities: { image: caps.includes('images') },
        sessionCapabilities: caps.includes('resume') ? { resume: {} } : {},
      },
      authMethods: caps.includes('auth') ? [{ id: 'browser', name: 'Browser' }] : [],
    };
  },
  authenticate: async (params) => {
    log({ event: 'authenticate', methodId: params.methodId });
    const reply = await ask('elicitation/create', {
      mode: 'url',
      message: 'Sign in',
      elicitationId: 'login-1',
      url: 'https://example.com/device?code=ABCD',
    });
    log({ event: 'login_elicitation', result: reply.result });
    return {};
  },
  'session/new': (params) => {
    const sessionId = `session-${process.pid}-${++sessions}`;
    log({
      event: 'new',
      sessionId,
      cwd: params.cwd,
      ...(version === 2 ? { mcpTypes: params.mcpServers?.map(({ type }) => type) } : {}),
    });
    if (version === 2) return { sessionId, ...v2Modes('default') };
    return { sessionId, ...modes(), configOptions: settings() };
  },
  'session/load': (params) => {
    log({ event: 'load', sessionId: params.sessionId });
    if (params.sessionId.startsWith('gone')) throw new Error('unknown session');
    say(params.sessionId, 'replayed history');
    return { ...modes() };
  },
  'session/resume': (params) => {
    log({
      event: 'resume',
      sessionId: params.sessionId,
      ...(version === 2 ? { mcpTypes: params.mcpServers?.map(({ type }) => type) } : {}),
    });
    if (version === 2) {
      if (caps.includes('replay-child')) {
        update(params.sessionId, {
          sessionUpdate: 'subagent_update',
          sessionId: 'replayed-worker',
          prompt: 'replayed task',
        });
        update('replayed-worker', {
          sessionUpdate: 'agent_message',
          messageId: 'old',
          content: [{ type: 'text', text: 'replay' }],
        });
      }
      state(params.sessionId, 'idle', { stopReason: 'cancelled' });
      return v2Modes('default');
    }
    if (params.sessionId.startsWith('gone')) throw new Error('unknown session');
    return { ...modes() };
  },
  'session/close': () => ({}),
  'session/set_mode': (params) => {
    log({ event: 'set_mode', modeId: params.modeId });
    return {};
  },
  'session/set_config_option': (params) => {
    if (version === 2) {
      log({
        event: 'set_config_v2',
        type: params.type,
        configId: params.configId,
        value: params.value,
      });
      return params.type === 'id' ? v2Modes(params.value) : v2Modes('default');
    }
    log({ event: 'set_config_option', configId: params.configId, value: params.value });
    selected[params.configId] = params.value === 'refused' ? 'other' : params.value;
    if (caps.includes('late-options') && params.configId === 'model') {
      setTimeout(
        () =>
          update(params.sessionId, {
            sessionUpdate: 'config_option_update',
            configOptions: settings(),
          }),
        30,
      );
      return { configOptions: settings().filter((option) => option.id === 'model') };
    }
    if (params.configId === 'effort' && caps.includes('model-replaced')) {
      selected.model = 'other';
      return {
        configOptions: settings().map((option) =>
          option.id === 'model' ? { ...option, id: 'replacement' } : option,
        ),
      };
    }
    if (params.configId === 'effort' && caps.includes('model-retyped')) {
      return {
        configOptions: settings().map((option) =>
          option.id === 'model' ? { ...option, category: 'mode' } : option,
        ),
      };
    }
    if (caps.includes('model-reset') && params.configId === 'effort') selected.model = 'default';
    return { configOptions: settings() };
  },
  'session/prompt': async (params) => {
    const text = params.prompt.map((block) => block.text).join('');
    log({ event: 'prompt', sessionId: params.sessionId, text, images: imageFacts(params.prompt) });
    const stopReason = await prompt(params.sessionId, text);
    log({ event: 'prompt_done', stopReason });
    return { stopReason, usage: { inputTokens: 3, outputTokens: 5, totalTokens: 8 } };
  },
};

log({
  event: 'spawn',
  pid: process.pid,
  cwd: process.cwd(),
  marker: process.env.ACP_FIXTURE_MARKER,
});
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'session/cancel') {
    log({ event: 'cancel' });
    cancel();
    return;
  }
  if (message.method === undefined) {
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
    return;
  }
  if (version === 2 && message.method === 'session/prompt') {
    void v2Prompt(message);
    return;
  }
  const handler = handlers[message.method];
  if (!handler) {
    if (message.id !== undefined)
      send({ id: message.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  Promise.resolve()
    .then(() => handler(message.params ?? {}))
    .then(
      (result) => send({ id: message.id, result }),
      () => send({ id: message.id, error: { code: -32000, message: 'refused' } }),
    );
});

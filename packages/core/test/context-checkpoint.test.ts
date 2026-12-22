import { canonicalJson, type RuntimeCheckpointState } from '@corral/contracts';
import { agentConfig } from '@corral/testkit';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { expect, it } from 'vitest';
import {
  checkpointForReplay,
  decodeContextCheckpoint,
  encodeContextCheckpoint,
} from '../src/context-checkpoint.ts';

const hash = (value: unknown) => bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));

it('reopens a legacy edit without exposing surrounding lines through sources or their cached pages', () => {
  const content = [{ type: 'text', text: 'Replaced one block.' }];
  const details = {
    diff: 'private context',
    patch: 'private patch',
    firstChangedLine: 5,
    extra: 1,
  };
  const source = {
    toolCallId: 'edit_call',
    sourceRef: 'result_edit_call',
    text: JSON.stringify({
      path: 'one.txt',
      sha256: 'a'.repeat(64),
      bytes: 100,
      created: false,
      piResult: { content, details },
    }),
  };
  const other = { toolCallId: 'other', sourceRef: 'result_other', text: 'Other evidence.' };
  const input = {
    sourceRef: 'source_example',
    text: JSON.stringify({ piResult: { details: { diff: 'documented example' } } }),
  };
  const inputRead = { ...input, toolCallId: 'input_read' };
  const artifactRead = { ...input, sourceRef: 'artv_example', toolCallId: 'artifact_read' };
  const editRead = { ...source, toolCallId: 'read_edit_call' };
  const page = (toolCallId: string, text: string) => ({
    role: 'toolResult',
    toolName: 'read_artifact',
    toolCallId: `read_${toolCallId}`,
    details: { toolCallId, text },
    content: [{ type: 'text', text }],
  });
  const unrelatedPage = page('other', other.text);
  const context = {
    messages: [
      page('edit_call', 'private context'),
      unrelatedPage,
      {
        ...page('reopened', 'private patch'),
        details: { artifactVersionId: source.sourceRef, text: 'private patch' },
      },
      page(editRead.toolCallId, 'private context'),
      page(inputRead.toolCallId, input.text),
    ],
  };
  const state: RuntimeCheckpointState = {
    version: 1,
    context: {
      version: 1,
      piVersion: '1.3.0',
      runtime: 'pi-sdk',
      context,
      contextHash: hash(context),
    },
    agent: agentConfig(),
    criteria: 'Keep the edit',
    protectedContext: { version: 1, text: 'current', hash: hash('current') },
    sources: [source, editRead, other, input, inputRead, artifactRead],
  };
  const original = canonicalJson(state);
  const replay = checkpointForReplay(state);
  expect(JSON.stringify(replay)).not.toContain('private');
  expect(JSON.parse(replay.sources?.[0]?.text ?? 'null').piResult).toEqual({
    content,
    details: { firstChangedLine: 5, diff: '', patch: '', extra: 1 },
  });
  expect(replay.context.context.messages[1]).toEqual(unrelatedPage);
  expect(replay.sources?.[1]).toEqual({ ...editRead, text: replay.sources?.[0]?.text });
  expect(replay.sources?.slice(2)).toEqual([other, input, inputRead, artifactRead]);
  expect(replay.context.context.messages.at(-1)).toEqual(page(inputRead.toolCallId, input.text));
  const { stored, chunks } = encodeContextCheckpoint(replay);
  expect(decodeContextCheckpoint(stored, (id) => chunks.get(id) ?? null)).toEqual(replay);
  expect(canonicalJson(state)).toBe(original);
});
it('immutable message chunks deduplicate growing checkpoints and reject missing or changed sources', () => {
  const context = { messages: [{ role: 'user', content: 'source '.repeat(10000), timestamp: 1 }] };
  const state: RuntimeCheckpointState = {
    version: 1,
    context: {
      version: 1,
      piVersion: '1.3.0',
      runtime: 'pi-core',
      context,
      contextHash: hash(context),
    },
    agent: agentConfig(),
    criteria: 'Preserve evidence',
    protectedContext: { version: 1, text: 'current', hash: hash('current') },
  };
  const first = encodeContextCheckpoint(state);
  const bodies = new Map(first.chunks);
  const next = JSON.parse(JSON.stringify(state));
  next.context.context.messages.push({ role: 'user', content: 'next', timestamp: 2 });
  next.context.contextHash = hash(next.context.context);
  const second = encodeContextCheckpoint(next);
  const extraBytes = [...second.chunks]
    .filter(([id]) => !bodies.has(id))
    .reduce((sum, [, text]) => sum + text.length, 0);
  expect(extraBytes).toBeLessThan(100);
  for (const [id, body] of second.chunks) bodies.set(id, body);
  expect(decodeContextCheckpoint(second.stored, (id) => bodies.get(id) ?? null)).toEqual(next);
  expect(decodeContextCheckpoint(state, () => null)).toEqual(state);
  expect(() =>
    decodeContextCheckpoint(
      { ...state, context: { ...state.context, contextHash: '0'.repeat(64) } },
      () => null,
    ),
  ).toThrow(/projection changed/);
  expect(() => decodeContextCheckpoint(first.stored, () => 'changed')).toThrow();
  expect(() => decodeContextCheckpoint(first.stored, () => null)).toThrow();
});

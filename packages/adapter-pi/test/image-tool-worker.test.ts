import { createHash } from 'node:crypto';
import { createTextAttachment } from '@corral/core';
import { linearCorral } from '@corral/testkit';
import {
  createFauxCore,
  fauxAssistantMessage,
  fauxToolCall,
  normalizeContext,
  type SimpleStreamOptions,
  type TranscriptContext,
} from '@earendil-works/pi-ai';
import { streamSimple as mistral } from '@earendil-works/pi-ai/api/mistral-conversations';
import { streamSimple as radius } from '@earendil-works/pi-ai/api/pi-messages';
import { MISTRAL_MODELS } from '@earendil-works/pi-ai/providers/mistral.models';
import { RADIUS_MODELS } from '@earendil-works/pi-ai/providers/radius.models';
import { expect, it } from 'vitest';
import { PiAgentAdapter } from '../src/adapter.ts';
import { memoryChannelPair } from '../src/channel.ts';
import { assertAnswerAttachmentPayload, assertImagePayload } from '../src/request-record.ts';
import {
  type AnswerAttachmentContent,
  corralToolResultContent,
} from '../src/tool-result-content.ts';
import { runWorker } from '../src/worker.ts';
import { ACCESS_TOKEN, recordingHost } from './harness.ts';

it('core worker supplies image read pixels to its next model request', async () => {
  const data =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZxkAAAAASUVORK5CYII=';
  const bytes = Buffer.from(data, 'base64');
  const faux = createFauxCore({});
  let seen = false;
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall('read_artifact', { artifactVersionId: 'artv_image' })], {
      stopReason: 'toolUse',
    }),
    (context) => {
      seen = context.messages.some(
        (message) =>
          message.role === 'toolResult' &&
          message.content.some((part) => part.type === 'image' && part.data === data),
      );
      return fauxAssistantMessage('Image observed.');
    },
  ]);
  const adapter = new PiAgentAdapter({
    spawn: () => {
      const pair = memoryChannelPair();
      runWorker(pair.worker, { streamFn: faux.streamSimple, resolveModel: () => faux.getModel() });
      return pair.host;
    },
    credentials: async () => ACCESS_TOKEN,
  });
  const { host } = recordingHost({
    executeTool: async (toolCallId) => ({
      ok: true,
      toolCallId,
      result: {
        artifactVersionId: 'artv_image',
        images: [
          {
            kind: 'image_attachment',
            imageId: 'artv_image',
            name: 'image.png',
            mime: 'image/png',
            bytes: bytes.length,
            width: 1,
            height: 1,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            data,
          },
        ],
      },
    }),
  });
  const role = linearCorral(['writer']).roles[0];
  if (!role) throw new Error('missing role');
  const handle = await adapter.start(
    {
      runId: 'run_1',
      executionId: 'exec_1',
      taskId: 'task_1',
      nodeId: 'writer',
      attemptNo: 1,
      role: { ...role, allowedCollaborationTools: ['read_artifact'] },
      modelProfile: 'model-a',
      mode: 'live',
      model: {
        profile: 'model-a',
        provider: 'openai',
        modelId: 'faux-1',
        auth: 'api_key',
        imageInput: true,
      },
      depth: 0,
      round: null,
      criteriaVersionId: 'crit_1',
      assignment: { kind: 'scheduled' },
      capabilities: { delegateTo: [], askTo: [] },
      inputs: [
        { name: 'brief', kind: 'run_input', artifactVersionId: null, text: 'Read the image.' },
      ],
    },
    host,
  );
  await handle.waitForSettlement();
  expect(seen).toBe(true);
});

it('formats question attachments as image and source-text blocks for the next model request', () => {
  const data = 'aW1hZ2U=';
  const result = corralToolResultContent('ask_user', {
    status: 'answered',
    answers: [{ questionId: 'note', attachments: [{ ref: 'attachment' }] }],
    images: [
      {
        kind: 'image_attachment',
        imageId: 'attachment',
        name: 'capture.png',
        mime: 'image/png',
        bytes: 5,
        width: 1,
        height: 1,
        sha256: 'a'.repeat(64),
        data,
      },
    ],
    textAttachments: [
      {
        kind: 'text_attachment',
        questionId: 'note',
        name: 'details.txt',
        mime: 'text/plain',
        bytes: 13,
        sha256: 'a'.repeat(64),
        text: 'Private notes',
      },
    ],
  });
  expect(result.content).toContainEqual({ type: 'image', mimeType: 'image/png', data });
  expect(
    result.content.some((part) => part.type === 'text' && part.text.includes('Private notes')),
  ).toBe(true);
  expect(JSON.stringify(result.details)).not.toContain(data);
});

it.each([
  [
    'Mistral',
    (context: TranscriptContext, options: SimpleStreamOptions) =>
      mistral(MISTRAL_MODELS['ministral-3b-latest'], context, options),
  ],
  [
    'Radius',
    (context: TranscriptContext, options: SimpleStreamOptions) =>
      radius(RADIUS_MODELS['deepseek-v4.1-flash'], context, options),
  ],
] as const)(
  'verifies question attachments in the installed %s serializer payload',
  async (_name, stream) => {
    const data =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZxkAAAAASUVORK5CYII=';
    const bytes = Buffer.from(data, 'base64');
    const image = {
      kind: 'image_attachment',
      imageId: 'capture',
      name: 'capture.png',
      mime: 'image/png',
      width: 1,
      height: 1,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      data,
    };
    const source = 'Source rows with their final newline.\n\t';
    let required: AnswerAttachmentContent[] = [];
    const answer = corralToolResultContent(
      'ask_user',
      {
        status: 'answered',
        answers: [{ questionId: 'details' }],
        images: [image],
        textAttachments: [
          { ...createTextAttachment('rows.txt', 'text/plain', source), questionId: 'details' },
        ],
      },
      (attachments) => {
        required = attachments;
      },
    );
    const call = fauxToolCall('ask_user', { key: 'fixture' });
    const context = normalizeContext({
      messages: [
        { role: 'user', content: 'Please inspect the evidence.', timestamp: 1 },
        fauxAssistantMessage([call], { stopReason: 'toolUse' }),
        {
          role: 'toolResult',
          toolCallId: call.id,
          toolName: call.name,
          content: answer.content,
          isError: false,
          timestamp: 2,
        },
      ],
    });
    let captured: { payload: unknown; api: string } | undefined;
    const response = await stream(context, {
      apiKey: ACCESS_TOKEN,
      fetch: async () => {
        throw new Error('unexpected dispatch');
      },
      onPayload: (actual, model) => {
        captured = { payload: actual, api: model.api };
        throw new Error('captured serialized request');
      },
    }).result();
    expect(response.errorMessage).toContain('captured serialized request');
    if (!captured) throw new Error('the serializer did not produce a request');
    const { api, payload } = captured;
    expect(required).toHaveLength(2);
    const json = JSON.stringify(payload);
    expect(() => assertImagePayload(JSON.parse(json), [image])).not.toThrow();
    expect(() => assertAnswerAttachmentPayload(JSON.parse(json), required, api)).not.toThrow();
    expect(json).toContain(JSON.stringify(source).slice(1, -1));
    expect(() =>
      assertAnswerAttachmentPayload(JSON.parse(json.replaceAll(data, '')), required, api),
    ).toThrow('required image missing');
    const withoutSource = JSON.parse(json.replaceAll(JSON.stringify(source).slice(1, -1), ''));
    expect(() =>
      assertAnswerAttachmentPayload(
        {
          ...withoutSource,
          ...(api === 'pi-messages' ? { messages: context.messages } : { context }),
        },
        required,
        api,
      ),
    ).toThrow('required question file missing');
  },
);

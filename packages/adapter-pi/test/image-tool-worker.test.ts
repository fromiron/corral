import { createHash } from 'node:crypto';
import { linearCorral } from '@corral/testkit';
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';
import { expect, it } from 'vitest';
import { PiAgentAdapter } from '../src/adapter.ts';
import { memoryChannelPair } from '../src/channel.ts';
import { corralToolResultContent } from '../src/tool-result-content.ts';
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

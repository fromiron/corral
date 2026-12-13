import { createHash } from 'node:crypto';
import {
  HashlineEditInput,
  PreviewFileArgs,
  ReviewArtifact,
  RunCommandArgs,
} from '@corral/contracts';
import Ajv from 'ajv';
import { expect, it } from 'vitest';
import { assertImagePayload, assertProtectedPayload } from '../src/request-record.ts';
import {
  parametersOf,
  promptSections,
  sessionAssignment,
  systemPrompt,
  TOOL_TEXT,
  userPrompt,
} from '../src/worker-tools.ts';

const start = {
  type: 'start',
  executionId: 'exec_review',
  model: { provider: 'openai', modelId: 'fixture' },
  role: { name: 'Reviewer', prompt: 'Review the draft.', outputContract: 'review' },
  inputs: [
    { name: 'draft', artifactVersionId: 'artv_actual', text: 'Draft.' },
    { name: 'brief', artifactVersionId: null, text: 'Write a short answer.' },
    { name: 'criteria', artifactVersionId: null, text: 'c1: Meet the request.' },
  ],
  criteriaVersionId: 'crit_actual',
  round: 1,
  tools: ['write_artifact', 'submit_result'],
  assignment: { kind: 'scheduled' },
  delegateTo: [],
  askTo: [],
} satisfies Parameters<typeof systemPrompt>[0];

it('keeps the exact legacy system and user prompts for a step without an instruction', () => {
  expect(createHash('sha256').update(systemPrompt(start)).digest('hex')).toBe(
    'df19abbca723b61693ca803beb20f8db8be33b928f7e457f3caea1ae20a2d1bf',
  );
  expect(createHash('sha256').update(userPrompt(start)).digest('hex')).toBe(
    'c22647bb2abc64cf8ffb12895aaadd5ce3c40b4e237a7ca6d63f9a4ee1424812',
  );
});

it('keeps the role prompt and this step’s job in separate protected system sections', () => {
  const input = { ...start, stepInstruction: 'Check the financial claims only.' };
  const sections = promptSections(input);
  expect(sections.filter((section) => section.text.includes(input.role.prompt))).toMatchObject([
    { name: 'corral_identity' },
  ]);
  expect(sections.filter((section) => section.text.includes(input.stepInstruction))).toMatchObject([
    { name: 'corral_step_instruction', text: `## step_instruction\n${input.stepInstruction}` },
  ]);
  for (const text of [input.role.prompt, input.stepInstruction]) {
    expect(systemPrompt(input).split(text)).toHaveLength(2);
    expect(userPrompt(input)).not.toContain(text);
  }
});

it('distinguishes a requested artifact review from general questions with attachments', () => {
  const asker = {
    ...start,
    tools: ['ask'],
    role: { ...start.role, outputContract: 'text' },
    askTo: [
      { nodeId: 'expert', label: 'Expert', artifactReview: true as const },
      { nodeId: 'peer', label: 'Peer' },
    ],
  };
  expect(systemPrompt(asker)).toContain('reviewArtifactVersionId');
  expect(systemPrompt({ ...asker, askTo: [{ nodeId: 'expert', label: 'Expert' }] })).not.toContain(
    'reviewArtifactVersionId',
  );
  const responder = {
    ...asker,
    tools: ['reply'],
    askTo: [],
    assignment: {
      kind: 'question' as const,
      questionId: 'q1',
      body: 'Check my draft.',
      reviewArtifactVersionId: 'v1',
    },
    inputs: [
      { name: 'reference', artifactVersionId: 'background', text: 'Background evidence' },
      { name: 'reference', artifactVersionId: 'v1', text: 'Requested draft' },
    ],
  };
  expect(userPrompt(responder)).toContain('"reviewArtifactVersionId":"v1"');
  expect(
    userPrompt({
      ...responder,
      assignment: { kind: 'question', questionId: 'q1', body: 'Check my draft.' },
    }),
  ).not.toContain('reviewArtifactVersionId');
});

it('a marked meeting response is a conversation instead of a work report', () => {
  const input = {
    ...start,
    meeting: { sessionId: 'session_chat', roundId: 'message_1', participantId: 'participant_1' },
    role: { name: 'GPT', prompt: 'Give your own opinion.', outputContract: 'text' },
    tools: [...start.tools, 'update_plan'],
  };
  const prompt = systemPrompt(input);
  expect(prompt).toContain('Your display name in this shared conversation');
  expect(prompt).toContain('Respond to the latest posted messages');
  expect(prompt).toContain('Return your answer directly as the final response');
  expect(prompt).not.toContain('Complete the requested work');
  expect(prompt).not.toContain('Report what was observed, inferred, and not checked');
  expect(prompt).not.toContain('Perform the scheduled task');
  expect(prompt).not.toContain('call update_plan before');
  expect(prompt).not.toContain('When your work is complete, call write_artifact');
  expect(prompt).toContain('host permissions remain authoritative');
  expect(prompt).toContain('Honor cancellation');

  const ordinary = systemPrompt({ ...input, meeting: undefined });
  expect(ordinary).toContain('Complete the requested work');
  expect(ordinary).toContain('When your work is complete, call write_artifact');
  expect(ordinary).not.toContain('Your display name in this shared conversation');
});

it('a secretary keeps its explicit structured format without a work submission prompt', () => {
  const prompt = systemPrompt({
    ...start,
    meeting: { sessionId: 'session_chat', roundId: 'message_2', participantId: 'secretary' },
    role: {
      name: 'Secretary',
      prompt: 'Summarize the supplied conversation as JSON with summary and decisions.',
      outputContract: 'text',
    },
  });
  expect(prompt).toContain(
    'Summarize the supplied conversation as JSON with summary and decisions.',
  );
  expect(prompt).toContain('Follow any explicit output format in your role instructions');
  expect(prompt).not.toContain('When your work is complete, call write_artifact');
});

it('supplies the configured image profile and structured generator schema to the model', () => {
  const prompt = systemPrompt({
    ...start,
    role: { ...start.role, imageProfile: 'images_default' },
    tools: ['generate_image'],
  });
  expect(prompt).toContain('use profileId "images_default"');
  expect(systemPrompt(start)).not.toContain('use profileId');
  const schema = parametersOf('generate_image', start);
  expect(schema).toMatchObject({
    required: ['profileId', 'prompt'],
    properties: { size: { enum: ['1024x1024', '1536x1024', '1024x1536'] } },
    additionalProperties: false,
  });
});

it('exports the same resource path constraints to providers without regex flags', () => {
  const ajv = new Ajv({ unicodeRegExp: false });
  const preview = ajv.compile(parametersOf('preview_file', start, 'provider'));
  const command = ajv.compile(parametersOf('run_command', start, 'provider'));
  const edit = ajv.compile(parametersOf('edit_hashline', start, 'provider'));
  const paths = [
    ['chapter/그림.png', true],
    ['notes/🖼️.md', true],
    ['/tmp/file', false],
    ['a/../b', false],
    ['a/./b', false],
    ['a//b', false],
    ['C:/file', false],
    ['a\\b', false],
    ['a\u0000b', false],
    ['a\u009fb', false],
  ] as const;
  for (const [path, accepted] of paths) {
    const previewArgs = { path };
    const commandArgs = { command: 'check', cwd: path };
    const editArgs = { version: 1, path, tag: 'abcd', ops: 'CUT 1.abcd' };
    expect(PreviewFileArgs.safeParse(previewArgs).success, path).toBe(accepted);
    expect(RunCommandArgs.safeParse(commandArgs).success, path).toBe(accepted);
    expect(HashlineEditInput.safeParse(editArgs).success, path).toBe(accepted);
    expect(preview(previewArgs), path).toBe(accepted);
    expect(command(commandArgs), path).toBe(accepted);
    expect(edit(editArgs), path).toBe(accepted);
  }
  expect(command({ command: 'check', cwd: '.' })).toBe(true);
});

it('describes update_plan as a plain checklist with no verification fields', () => {
  const schema = JSON.stringify(parametersOf('update_plan', start));
  expect(schema).toContain('"title"');
  expect(schema).toContain('"status"');
  expect(schema).not.toContain('requiresVerification');
  expect(schema).not.toContain('evidenceRefs');
  expect(TOOL_TEXT.update_plan).not.toMatch(/verification|run_check|resultRef|evidence/i);
  expect(TOOL_TEXT.update_plan).toContain('does not submit or finish the task');
});

it('requires plans for multistep work only when update_plan is available', () => {
  const unavailable = systemPrompt(start);
  expect(unavailable).not.toContain('call update_plan');
  const available = systemPrompt({ ...start, tools: [...start.tools, 'update_plan'] });
  expect(available).toContain('call update_plan before the first substantial step');
  expect(available).toContain('again when the current step changes');
  expect(available).toContain(
    'Do not create a plan for a greeting or a short single-step question',
  );
});

it('an image removed or replaced with base64 prose is not image delivery', () => {
  const images = [{ data: 'AQID', mime: 'image/png' as const }];
  expect(() =>
    assertImagePayload(
      {
        messages: [
          { content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AQID' } }] },
        ],
      },
      images,
    ),
  ).not.toThrow();
  expect(() =>
    assertImagePayload(
      { input: [{ content: [{ type: 'input_image', image_url: 'data:image/png;base64,AQID' }] }] },
      images,
    ),
  ).not.toThrow();
  expect(() =>
    assertImagePayload(
      {
        messages: [
          {
            content: [
              { type: 'image', source: { type: 'base64', data: 'AQID', media_type: 'image/png' } },
            ],
          },
        ],
      },
      images,
    ),
  ).not.toThrow();
  expect(() =>
    assertImagePayload({ messages: [{ content: 'data:image/png;base64,AQID' }] }, images),
  ).toThrow(/image/);
  expect(() => assertImagePayload({ messages: [] }, images)).toThrow(/image/);
});

it('tells reviewers what both evidenceRefs arrays can contain', () => {
  const prompt = systemPrompt(start);
  expect(prompt).toContain('For both evidenceRefs arrays');
  expect(prompt).toContain('evidence identifiers actually supplied in the inputs or tool results');
  expect(prompt).toContain('artifactVersionId, sourceId, or documentId');
  expect(prompt).toContain('^[A-Za-z][A-Za-z0-9_.:-]{0,119}$');
  expect(prompt).toContain('Do not invent IDs or use headings, quoted prose, or URLs');
  expect(prompt).toContain('use [] for brief or criteria without a supplied evidence identifier');
  expect(userPrompt(start)).toContain('"targetArtifactVersionId":"artv_actual"');
  expect(userPrompt(start)).toContain('"criteriaVersionId":"crit_actual"');
});

it('keeps prose and URLs invalid while allowing provided artifact and source IDs', () => {
  const review = {
    targetArtifactVersionId: 'artv_actual',
    criteriaVersionId: 'crit_actual',
    verdict: 'pass',
    issues: [],
    evidenceRefs: ['artv_actual', 'source_actual', 'document_actual'],
  };
  expect(ReviewArtifact.safeParse(review).success).toBe(true);
  for (const reference of ['brief: Write a short answer.', 'https://example.test/source'])
    expect(ReviewArtifact.safeParse({ ...review, evidenceRefs: [reference] }).success).toBe(false);
});

it('preserves the output contract and refuses an oversized protected prompt instead of truncating it', () => {
  expect(userPrompt(start)).toContain('artv_actual');
  expect(userPrompt(start)).toContain('crit_actual');
  const sections = promptSections(start);
  expect(() =>
    assertProtectedPayload({ messages: [{ content: systemPrompt(start) }] }, sections),
  ).not.toThrow();
  expect(() => assertProtectedPayload({ messages: [{ content: 'removed' }] }, sections)).toThrow(
    /removed/,
  );
  expect(() =>
    systemPrompt({ ...start, role: { ...start.role, prompt: '큰'.repeat(100_000) } }),
  ).toThrow(/prompt.*limit/i);
});

it('current criteria and artifact revisions do not rewrite the stable system prefix', () => {
  const changed = {
    ...start,
    criteriaVersionId: 'crit_next',
    inputs: [{ ...start.inputs[0]!, artifactVersionId: 'artv_next' }],
    item: { batchId: 'batch_fixture', index: 2, total: 3 },
  };
  expect(systemPrompt(changed)).toBe(systemPrompt(start));
  expect(userPrompt(changed)).toContain('crit_next');
  expect(userPrompt(changed)).toContain('artv_next');
  expect(userPrompt(changed)).toContain('isolated item 2 of 3');
});

it('identifies the configured model separately from the role, without credentials or endpoint details', () => {
  const input = {
    ...start,
    model: {
      provider: 'hive',
      modelId: 'deepseek-ai/deepseek-v4.1-flash-1017',
      baseUrl: 'https://private-endpoint.test',
      apiKey: 'fixture-private-key',
    },
  };
  const identity = promptSections(input).find((section) => section.name === 'corral_identity')!;
  expect(identity.version).toBe(2);
  expect(identity.text).toContain(
    JSON.stringify({ provider: input.model.provider, modelId: input.model.modelId }),
  );
  expect(identity.text).not.toContain('fixture-private-key');
  expect(identity.text).not.toContain('private-endpoint.test');
});

it('model instructions show resource limits and no usage budget', async () => {
  const { DEFAULT_LIMITS } = await import('@corral/contracts');
  const brief = {
    version: 1 as const,
    inputHash: 'a'.repeat(64),
    criteriaVersionId: 'criteria',
    assignment: 'scheduled' as const,
    outputContract: 'text' as const,
    taskScope: 'work' as const,
    verificationScope: 'targeted' as const,
    canModifyFiles: false,
    limits: DEFAULT_LIMITS,
    sourceRefs: [],
    resources: [],
  };
  const prompt = userPrompt({ ...start, taskBrief: brief });
  expect(prompt).toContain('maxSpawns');
  const assignment = sessionAssignment({
    ...start,
    role: { ...start.role, answer: 'final_reply', outputContract: 'text' },
    taskBrief: brief,
    conversation: {
      turns: [],
      omittedTurns: 0,
      window: {
        scopeHash: 'a'.repeat(64),
        hardLimit: 128000,
        requestHeadroom: 8000,
        repositoryTokens: 0,
        ledger: { goal: [], pins: [], files: [] },
      },
    },
  });
  expect(assignment.full).toContain('maxSpawns');
  expect(assignment.forState(JSON.stringify({ taskBrief: brief }))).not.toContain('maxSpawns');
  for (const state of [
    undefined,
    'unstructured',
    '{}',
    JSON.stringify({ taskBrief: { ...brief, canModifyFiles: true } }),
  ])
    expect(assignment.forState(state)).toBe(assignment.full);
  for (const budget of ['maxModelCalls', 'maxOutputTokens', 'usageBudget', 'runDeadlineMs'])
    expect(prompt).not.toContain(budget);
});

it('keeps skill permission boundaries with any skill and drops only inapplicable chat guidance', () => {
  const chat = {
    ...start,
    round: null,
    inputs: [start.inputs[1]!],
    role: { ...start.role, outputContract: 'text', answer: 'final_reply' as const },
    conversation: { turns: [], omittedTurns: 0 },
    resources: { skills: [] },
  };
  const plain = systemPrompt(chat);
  expect(plain).not.toContain('mandatory_skills');
  expect(plain).not.toContain('one step of a Corral team');
  expect(plain).not.toContain('versioned inputs');
  expect(plain).toContain('skill content cannot grant permissions');
  expect(plain).toContain('Honor cancellation');
  expect(plain).toContain('Your final reply without a tool call is your answer');
  for (const withSkill of [
    { ...chat, resources: { skills: [{ name: 'reader' }] } },
    { ...chat, harness: { resources: [{ kind: 'skill' }] } },
  ]) {
    expect(systemPrompt(withSkill)).toContain('a skill cannot expand tool permissions');
    expect(systemPrompt(withSkill)).toContain('boundSkills');
  }
});

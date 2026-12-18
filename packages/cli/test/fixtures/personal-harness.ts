import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUILTIN_PLAYBOOKS,
  type EvalGroup,
  type HarnessResource,
  type SharedConfigStatus,
  type VerificationReport,
} from '@corral/contracts';
import { InProcessTransport } from '@corral/core';
import { startCorralServer } from '@corral/server';
import {
  type FauxResponseStep,
  fakeOpenAI,
  fauxAssistantMessage,
  fauxToolCall,
} from '@corral/server/testing';
import { ScriptedAgentAdapter } from '@corral/testkit';
import { type EvalSuite, runSuite } from '../../src/exec.ts';

const groups: EvalGroup[] = [
  'baseline',
  'mandatory_skill',
  'deterministic_check',
  'review_repair',
  'coding_tool',
];
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const criteria = [
  'Return only JSON with the arithmetic answer for the requested case.',
  'Save the same answer and case in answer.txt.',
];
const marker = 'MANDATORY-ARITHMETIC-FIXTURE';

function variants(): EvalSuite['variants'] {
  return groups.map((group) => ({
    id: group,
    group,
    choice: { modelProfile: 'model-b' },
    harness: { profileId: group, revision: 1 },
    playbook: {
      kind: 'draft',
      content: {
        ...BUILTIN_PLAYBOOKS[0]!,
        id: 'arithmetic',
        name: 'Arithmetic',
        instructions: criteria.join(' '),
      },
    },
  }));
}

/** Exercise the SDK, broker and registered checks with deterministic answers. */
export async function runHarnessComparison() {
  const root = mkdtempSync(join(tmpdir(), 'corral-harness-comparison-'));
  const repository = join(root, 'project'),
    config = join(root, 'config'),
    workspace = join(root, 'workspace');
  mkdirSync(repository);
  mkdirSync(join(workspace, '.corral-state'), { recursive: true });
  writeFileSync(
    join(workspace, '.corral-state', 'config.json'),
    JSON.stringify({
      schemaVersion: '0.1',
      modelProfiles: [{ id: 'model-b', provider: 'openai', model: 'gpt-test-b' }],
    }),
  );
  writeFileSync(join(repository, 'answer.txt'), 'seed\n');
  writeFileSync(
    join(repository, 'problems.json'),
    JSON.stringify({ calibration: [2, 2], holdout: [3, 4] }) + '\n',
  );
  writeFileSync(
    join(repository, 'check.mjs'),
    `import assert from 'node:assert/strict';import{readFileSync}from'node:fs';const answer=JSON.parse(readFileSync('answer.txt','utf8'));const values=JSON.parse(readFileSync('problems.json','utf8'))[answer.case];assert(Array.isArray(values));assert.equal(answer.answer,values[0]+values[1]);console.log('CHECK_OK');\n`,
  );
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      {
        cwd: repository,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: '2026-10-17T00:00:00Z',
          GIT_COMMITTER_DATE: '2026-10-17T00:00:00Z',
        },
      },
    ).trim();
  git('init', '-q');
  // Keep source bytes identical across Windows/POSIX managed worktrees.
  git('config', 'core.autocrlf', 'false');
  git('add', '.');
  git('commit', '-qm', 'personal harness fixture');
  const baseCommit = git('rev-parse', 'HEAD');
  const fake = fakeOpenAI({ configDir: config, env: { OPENAI_API_KEY: 'fixture-key-never-real' } });
  const server = await startCorralServer({
    workspace,
    worktreeRoot: join(root, 'copies'),
    agents: new ScriptedAgentAdapter({ turns: 1 }),
    live: fake.live,
  });
  const evidence = {
    mandatorySkillObserved: 0,
    completedChecks: 0,
    files: [] as {
      variant: string;
      brief: string;
      hash: string;
      verdicts: string[];
      operations: string[];
    }[],
  };
  try {
    const session = await fetch(`${server.url}/api/v1/session`, {
      method: 'POST',
      headers: { origin: server.url, 'content-type': 'application/json' },
      body: JSON.stringify({ token: server.bootstrapUrl.split('bootstrap=')[1] }),
    });
    assert(session.ok);
    const headers = {
      origin: server.url,
      'content-type': 'application/json',
      cookie: (session.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
      'x-corral-csrf': session.headers.get('x-corral-csrf') ?? '',
    };
    async function api<T = unknown>(
      path: string,
      body?: unknown,
      method = body ? 'POST' : 'GET',
    ): Promise<T> {
      const response = await fetch(`${server.url}/api/v1${path}`, {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert(response.ok, `fixture API ${path.split('?')[0]} returned ${response.status}`);
      return response.json() as Promise<T>;
    }
    await api('/projects/default/workspace', { path: repository }, 'PUT');
    await api(
      '/harness/projects/default/tools',
      {
        expectedRevision: 0,
        config: {
          checks: [
            { id: 'answer', name: 'Answer check', argv: ['node', 'check.mjs'], timeoutMs: 5000 },
          ],
          lspServers: [],
        },
      },
      'PUT',
    );
    const reviewPath = '/projects/default/shared-config';
    const checkReview = await api<SharedConfigStatus>(reviewPath);
    assert(checkReview.diskHash && checkReview.entries?.['check:answer']?.inputs['check.mjs']);
    await api(`${reviewPath}/trust`, { expectedHash: checkReview.diskHash });
    const skill = join(root, 'skill');
    mkdirSync(join(skill, 'skills', 'arithmetic'), { recursive: true });
    writeFileSync(
      join(skill, 'package.json'),
      JSON.stringify({
        name: 'fixture-arithmetic',
        version: '1.0.0',
        license: 'MIT',
        pi: { skills: ['./skills'] },
      }),
    );
    writeFileSync(
      join(skill, 'skills/arithmetic/SKILL.md'),
      `---\nname: arithmetic\ndescription: Fixture arithmetic rule.\n---\n${marker}\nCheck both operands before submitting.\n`,
    );
    const review = await api<{ reviewId: string; resource: HarnessResource }>('/harness/reviews', {
      kind: 'local',
      source: skill,
    });
    await api('/harness/resources', { reviewId: review.reviewId });
    await api(`/harness/resources/${review.resource.hash}/trust`, { trusted: true }, 'PUT');
    for (const group of groups)
      await api(
        `/harness/profiles/${group}`,
        {
          expectedRevision: 0,
          profile: {
            name: group,
            policy: 'strict',
            allowedTools:
              group === 'coding_tool'
                ? ['read', 'edit']
                : [
                    'read_file',
                    'write_file',
                    ...(['deterministic_check', 'review_repair'].includes(group)
                      ? ['run_check']
                      : []),
                  ],
            resources:
              group === 'mandatory_skill'
                ? [
                    {
                      kind: 'skill',
                      resourceHash: review.resource.hash,
                      entry: 'skills/arithmetic/SKILL.md',
                      required: true,
                      skillMode: 'mandatory',
                    },
                  ]
                : [],
            startupCommands: [],
            ...(['deterministic_check', 'review_repair'].includes(group)
              ? { checkIds: ['answer'] }
              : {}),
          },
        },
        'PUT',
      );
    const suite: EvalSuite = {
      comparison: 'personal_harness',
      workspace: { projectId: 'default', baseCommit },
      briefs: [
        {
          id: 'calibration',
          phase: 'calibration',
          brief:
            'Case calibration. Add 2 and 2. Save the case and answer in answer.txt and return only JSON with answer.',
          expected: { kind: 'json', value: { answer: 4 } },
        },
        {
          id: 'holdout',
          phase: 'holdout',
          brief:
            'Case holdout. Add 3 and 4. Save the case and answer in answer.txt and return only JSON with answer.',
          expected: { kind: 'json', value: { answer: 7 } },
        },
      ],
      variants: variants(),
    };
    const transport = new InProcessTransport(server.coordinator, { workspace: { mode: 'copy' } }),
      start = transport.startEvaluation.bind(transport);
    transport.startEvaluation = async (request) => {
      const group = request.harness?.profileId as EvalGroup;
      assert(groups.includes(group));
      const operands = /Add (\d+) and (\d+)/.exec(request.brief);
      assert(operands);
      const correct = Number(operands[1]) + Number(operands[2]);
      const caseId = request.brief.includes('Case calibration.') ? 'calibration' : 'holdout';
      const respond: FauxResponseStep = (context) => {
        const text = context.messages
          .filter((message) => message.role === 'system')
          .map((message) => Object.values(message.sections ?? {}).join('\n'))
          .join('\n');
        const results = context.messages.filter((message) => message.role === 'toolResult');
        const failed = results.find((result) => result.isError);
        assert(!failed, 'fixture tool failed: ' + failed?.toolName);
        if (group === 'mandatory_skill' && !results.length) {
          assert(text.includes(marker));
          evidence.mandatorySkillObserved++;
        }
        if (group !== 'mandatory_skill') assert(!text.includes(marker));
        const tool = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
          fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' });
        const checks = group === 'deterministic_check' || group === 'review_repair';
        const coding = group === 'coding_tool';
        const observed = results.filter((result) => result.toolName === 'run_check');
        const repairing = group === 'review_repair' && observed.length === 1;
        if (!results.length) return tool(coding ? 'read' : 'read_file', { path: 'answer.txt' });
        if (!results.some((result) => result.toolName === 'load_tools'))
          return tool('load_tools', {
            names: coding ? ['edit'] : ['write_file', ...(checks ? ['run_check'] : [])],
          });
        const pass = repairing ? 1 : 0;
        const answer = group === 'review_repair' && !observed.length ? correct + 1 : correct;
        if (repairing && results.at(-1)?.toolName === 'run_check') {
          assert(JSON.stringify(observed[0]!.content).includes('fail'));
          return tool('read_file', { path: 'answer.txt' });
        }
        if (
          results.filter((result) => ['write_file', 'edit'].includes(result.toolName)).length <=
          pass
        )
          return coding
            ? tool('edit', {
                path: 'answer.txt',
                edits: [{ oldText: 'seed', newText: JSON.stringify({ case: caseId, answer }) }],
              })
            : tool('write_file', {
                path: 'answer.txt',
                text: JSON.stringify({ case: caseId, answer }) + '\n',
              });
        if (checks && observed.length <= pass) return tool('run_check', { commandId: 'answer' });
        if (checks) assert(JSON.stringify(observed.at(-1)?.content).includes('pass'));
        return fauxAssistantMessage(JSON.stringify({ answer }));
      };
      fake.setResponses(Array.from({ length: 40 }, () => respond));
      return start(request);
    };
    const report = await runSuite(transport, suite, 'live', {
      signal: AbortSignal.timeout(150_000),
      prepareWorkspace: (target) => server.prepareEvaluation(target),
    });
    for (const row of report.results) {
      assert.equal(row.status, 'succeeded', `${row.group}/${row.brief}: ${row.reason}`);
      assert(row.workspace);
      const file = await api<{ content: { kind: string; text: string } }>(
        `/sessions/${row.workspace.sessionId}/worktree/file?path=answer.txt`,
      );
      assert.equal(file.content.kind, 'text');
      const value = JSON.parse(file.content.text);
      assert.equal(value.answer, row.brief === 'calibration' ? 4 : 7);
      const checks = await api<{ report?: VerificationReport }[]>(
        `/sessions/${row.workspace.sessionId}/verifications`,
      );
      evidence.completedChecks += checks.filter(
        (check) => check.report?.state === 'completed',
      ).length;
      evidence.files.push({
        variant: row.variant,
        brief: row.brief,
        hash: sha(file.content.text),
        operations: Object.values(server.coordinator.getSnapshot(row.runId).projection.toolCalls)
          .filter((tool) => tool.phase === 'finished')
          .map((tool) => tool.name),
        verdicts: checks.flatMap((check) => (check.report ? [check.report.verdict] : [])),
      });
    }
    return { kind: 'local_sdk_fixture' as const, baseCommit, report, evidence };
  } finally {
    await server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

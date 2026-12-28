import {
  DEFAULT_PR_BODY_SETTINGS,
  OBSERVATION_KEYS,
  PR_BLOCK_END,
  PR_BLOCK_START,
  PR_BODY_LIMIT_BYTES,
  type PrAttemptRow,
  PrBlockFold,
  PrBlockInput,
  type PrBodySettings,
} from '@corral/contracts';
import { describe, expect, it } from 'vitest';
import {
  locatePrBlock,
  neutralizePrMarkers,
  planPrBody,
  prBlockDigest,
  renderPrBlock,
  utf8Bytes,
} from '../src/pr-block.ts';

// docs/specs/features/pull-requests.md "Corral 블록": the one function that draws the block.

const HEAD = '9c41e0a7d1f0b2c3d4e5f60718293a4b5c6d7e8f';
const TREE = 'a'.repeat(40);
const BASE_TREE = 'b'.repeat(40);
const TOKEN = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
const LOCAL = '/home/u/x';
const POISON = `lint ${TOKEN} ${LOCAL} ${PR_BLOCK_END} | \`tick\``;
const SETTING_KEYS = Object.keys(DEFAULT_PR_BODY_SETTINGS) as (keyof PrBodySettings)[];

const row = (label: string, over: Partial<PrAttemptRow> = {}): PrAttemptRow => ({
  label,
  model: 'deepseek-chat',
  driver: { kind: 'corral' },
  runId: `run_${label.toLowerCase()}`,
  status: 'succeeded',
  checks: { passed: 3, failed: 1, inconclusive: 0, running: 0, notRun: 2 },
  files: 4,
  claims: { contradicted: 1, unbacked: 2 },
  ...over,
});

const paths = (count: number) =>
  Array.from({ length: count }, (_, index) => `src/feature/file-${index}.ts`);

function fullInput(fileCount = 3, others = 2): PrBlockInput {
  return {
    v: 1,
    asOf: '2026-12-10T09:41:27.000Z',
    testing: {
      state: 'ready',
      value: {
        tree: TREE,
        checks: [
          { label: 'unit', verdict: 'passed', elsewhere: null },
          { label: 'e2e', verdict: 'not_run', elsewhere: 'failed' },
          { label: 'lint', verdict: 'running', elsewhere: null },
          { label: 'build', verdict: 'queued', elsewhere: null },
        ],
      },
    },
    proofBrief: {
      state: 'ready',
      value: {
        brief: { baseTree: BASE_TREE, headTree: TREE },
        comparison: { baseTree: BASE_TREE, headTree: TREE },
        criteria: { count: 3, reviewFindings: 1, counterFindings: 0, status: { kind: 'observed' } },
        checks: [{ label: 'unit', base: 'fail', head: 'pass', change: 'fixed' }],
        visual: {
          status: { kind: 'observed' },
          scenarios: [
            { scenarioId: 'home', status: { kind: 'unavailable', reason: 'build_failed' } },
          ],
          pairs: [
            {
              scenarioId: 'settings',
              scenarioRevision: 2,
              width: 1280,
              height: 800,
              theme: 'dark',
              observed: true,
            },
          ],
        },
        captures: {
          headSha: HEAD,
          pairs: [
            {
              scenarioId: 'settings',
              base:
                'https://github.com/o/r/blob/' +
                'c'.repeat(40) +
                '/proof/0a0a0a0a-1b1b1b1b/0123456789abcdef-base.png',
              head:
                'https://github.com/o/r/blob/' +
                'c'.repeat(40) +
                '/proof/0a0a0a0a-1b1b1b1b/0123456789abcdef-head.png',
              pixelDiffRatio: 0.0125,
            },
          ],
        },
      },
    },
    attempt: {
      state: 'ready',
      value: {
        this: row('B'),
        others: Array.from({ length: others }, (_, index) =>
          row(String.fromCharCode(67 + index), {
            model: 'glm-5',
            status: index % 2 ? 'failed' : 'succeeded',
          }),
        ),
        group: {
          total: others + 1,
          origin: 'multi_model',
          sameRequest: true,
          sameStartTree: true,
          startTree: BASE_TREE,
        },
        endTree: TREE,
        headVsEnd: {
          same: false,
          reasons: ['person'],
          paths: ['src/feature/file-0.ts', 'secret/x.ts'],
        },
      },
    },
    files: {
      state: 'ready',
      value: paths(fileCount).map((path, index) => ({
        path,
        status: 'modified' as const,
        origin: (['write_tool', 'command', 'unknown'] as const)[index % 3]!,
        attempt: 'B',
        afterAttempt: false,
      })),
    },
    claims: {
      state: 'ready',
      value: [
        { kind: 'tests', status: 'backed', backedBy: ['unit'] },
        { kind: 'build', status: 'unbacked', backedBy: [] },
      ],
    },
    howItRan: {
      state: 'ready',
      value: {
        driver: { kind: 'corral' },
        levels: Object.fromEntries(
          OBSERVATION_KEYS.map((key) => [key, { level: 'observed' }]),
        ) as never,
        toolCalls: [
          { basis: 'mode', mode: 'auto', count: 12 },
          { basis: 'approval', mode: null, count: 1 },
        ],
        permissionAnswers: [],
        waitedOnPerson: 1,
      },
    },
    summaryOrigin: {
      source: 'model',
      model: 'deepseek-chat',
      inputCut: true,
      editedBeforeOpen: false,
    },
  };
}

function poisonedInput(): PrBlockInput {
  const input = fullInput();
  if (
    input.testing.state !== 'ready' ||
    input.proofBrief.state !== 'ready' ||
    input.attempt.state !== 'ready' ||
    input.claims.state !== 'ready' ||
    input.files.state !== 'ready'
  )
    throw new Error('fixture');
  input.testing.value.checks[0]!.label = POISON;
  input.proofBrief.value.checks[0]!.label = POISON;
  input.proofBrief.value.visual.scenarios[0]!.scenarioId = 'corral:evidence:end';
  input.attempt.value.this.model = POISON;
  input.attempt.value.this.runId = 'corral:evidence:start';
  input.attempt.value.others[0]!.model = PR_BLOCK_START;
  input.claims.value[0]!.backedBy = [POISON];
  input.files.value.push({
    path: `docs/${PR_BLOCK_END}.md`,
    status: 'added',
    origin: 'person',
    attempt: null,
    afterAttempt: true,
  });
  input.summaryOrigin!.model = POISON;
  return PrBlockInput.parse(input);
}

const options = (fileCount = 3) => ({ headSha: HEAD, prPaths: paths(fileCount) });
const count = (text: string, needle: string) => text.split(needle).length - 1;
const ALL_OFF = { ...DEFAULT_PR_BODY_SETTINGS, testing: false, proofBrief: false, evidence: false };

describe('renderPrBlock', () => {
  it('shows inconclusive attempts and incompatible comparisons without claiming a regression', () => {
    const input = fullInput();
    if (input.testing.state !== 'ready' || input.proofBrief.state !== 'ready') throw Error();
    input.testing.value.checks = [
      {
        label: 'Unit',
        verdict: 'inconclusive',
        elsewhere: null,
        reason: 'timed_out',
        verificationId: 'retry',
      },
    ];
    input.proofBrief.value.checks = [
      {
        label: 'Unit',
        base: 'pass',
        head: 'inconclusive',
        change: 'comparison_unavailable',
        headReason: 'timed_out',
        headVerificationId: 'retry',
      },
      {
        label: 'Lint',
        base: 'pass',
        head: 'fail',
        change: 'comparison_unavailable',
        comparisonReason: 'configuration_changed',
      },
      {
        label: 'Build',
        base: 'inconclusive',
        head: 'inconclusive',
        change: 'comparison_unavailable',
        baseReason: 'setup_changed_tree',
        headReason: 'cleanup_unconfirmed',
      },
    ];
    const block = renderPrBlock(input, DEFAULT_PR_BODY_SETTINGS, options())!;
    expect(block).toContain('- `Unit`: inconclusive (the check timed out, `retry`)');
    expect(block).toContain(
      '| `Unit` | pass | inconclusive (the check timed out, `retry`) | Comparison unavailable |',
    );
    expect(block).toContain(
      '| `Lint` | pass | fail | Comparison unavailable (check conditions differ) |',
    );
    expect(block).toContain(
      '| `Build` | inconclusive (dependency installation changed the temporary copy) | inconclusive (cleanup could not be confirmed) | Comparison unavailable |',
    );
    expect(block).not.toContain('Newly failing');
    expect(block).not.toContain('Unchanged');
  });
  it('keeps credentials, local paths and marker text in values out of every switch combination', () => {
    const input = poisonedInput();
    const prPaths = [...paths(3), `docs/${PR_BLOCK_END}.md`];
    for (let bits = 0; bits < 2 ** SETTING_KEYS.length; bits++) {
      const settings = Object.fromEntries(
        SETTING_KEYS.map((key, index) => [key, Boolean(bits & (1 << index))]),
      ) as PrBodySettings;
      for (const fold of bits % 64 === 63 ? PrBlockFold.options : (['full'] as const)) {
        const block = renderPrBlock(input, settings, { headSha: HEAD, prPaths, fold });
        if (!settings.testing && !settings.proofBrief && !settings.evidence) {
          expect(block).toBeNull();
          continue;
        }
        if (block === null) throw new Error(`no block for ${bits}`);
        expect(block).not.toContain('ghp_');
        expect(block).not.toContain('/home/u');
        expect(count(block, 'corral:evidence:start')).toBe(1);
        expect(count(block, 'corral:evidence:end')).toBe(1);
        expect(locatePrBlock(`## Summary\n\nx\n\n${block}`).kind).toBe('one');
        expect(block.includes('## Testing')).toBe(settings.testing && fold !== 'omitted');
        expect(block.includes('## Corral evidence · head 9c41e0a')).toBe(
          settings.evidence && fold !== 'omitted',
        );
      }
    }
  });

  it('draws every part in the fixed order and says when the records were made, not the time now', () => {
    const block = renderPrBlock(fullInput(), DEFAULT_PR_BODY_SETTINGS, options())!;
    const order = [
      PR_BLOCK_START,
      '## Testing',
      '## Proof Brief',
      '## Corral evidence · head 9c41e0a',
      'Attempt B of 3',
      '| **B** |',
      'Files in this PR: 3, origin recorded for 2.',
      'Claims: ',
      'How it ran: Corral',
      'Summary: ',
      PR_BLOCK_END,
    ].map((part) => block.indexOf(part));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBe(0);
    expect(block).toContain('Updated 2026-12-10 09:41 UTC');
    expect(block).toContain('Recorded by Corral for the contents of head 9c41e0a (tree aaaaaaaa):');
    expect(block).toContain('- `e2e`: not run on this commit (failed on different contents)');
    expect(block).toContain('- `lint`: running on this commit');
    expect(block).toContain('- `build`: queued on this commit');
    expect(block).toContain('| `unit` | fail | pass | Fixed |');
    expect(renderPrBlock(fullInput(), DEFAULT_PR_BODY_SETTINGS, options())).toBe(block);
  });

  it('cuts a long label at 120 characters without splitting one, inside a code span', () => {
    const input = fullInput();
    if (input.testing.state !== 'ready') throw new Error('fixture');
    input.testing.value.checks = [
      { label: 'x'.repeat(119) + '😀'.repeat(30), verdict: 'passed', elsewhere: null },
    ];
    const block = renderPrBlock(input, DEFAULT_PR_BODY_SETTINGS, options())!;
    expect(block).toContain(`- \`${'x'.repeat(119)}😀…\`: passed`);
    expect(/\p{Cs}/u.test(block)).toBe(false);
  });

  it('escapes a pipe in a table cell', () => {
    const input = fullInput();
    if (input.proofBrief.state !== 'ready') throw new Error('fixture');
    input.proofBrief.value.checks[0]!.label = 'a|b';
    expect(renderPrBlock(input, DEFAULT_PR_BODY_SETTINGS, options())).toContain('| `a\\|b` |');
  });

  it('shows a path only when the PR diff has it', () => {
    const block = renderPrBlock(fullInput(5), DEFAULT_PR_BODY_SETTINGS, options(2))!;
    expect(block).toContain('src/feature/file-1.ts');
    expect(block).not.toContain('src/feature/file-2.ts');
    expect(block).not.toContain('secret/x.ts');
    expect(block).toContain('Files in this PR: 2, origin recorded for 2.');
  });

  it('draws one pending line for an input that does not pass the schema', () => {
    const pending = `${PR_BLOCK_START}\nCorral evidence pending · head 9c41e0a\n${PR_BLOCK_END}`;
    const extra = { ...fullInput(), prompt: `the request text ${TOKEN}` };
    expect(renderPrBlock(extra, DEFAULT_PR_BODY_SETTINGS, options())).toBe(pending);
    const local = {
      ...fullInput(),
      observedCommands: [{ display: 'pnpm run private:check', exitCode: 0 }],
    };
    expect(PrBlockInput.safeParse(local).success).toBe(false);
    expect(renderPrBlock(local, DEFAULT_PR_BODY_SETTINGS, options())).toBe(pending);
    expect(renderPrBlock(null, DEFAULT_PR_BODY_SETTINGS, options())).toBe(pending);
    expect(renderPrBlock(null, ALL_OFF, options())).toBeNull();
    expect(
      renderPrBlock(null, DEFAULT_PR_BODY_SETTINGS, { headSha: LOCAL, prPaths: [] }),
    ).not.toContain('/home');
  });

  it('has no attempt table without a group and says claims were not reported', () => {
    const input = fullInput();
    input.attempt = { state: 'missing', reason: 'no_group' };
    input.claims = { state: 'missing', reason: 'not_reported' };
    const block = renderPrBlock(input, DEFAULT_PR_BODY_SETTINGS, options())!;
    expect(block).not.toContain('Attempt');
    expect(block).toContain('Claims: not reported');
    input.files = { state: 'pending' };
    input.howItRan = { state: 'pending' };
    const waiting = renderPrBlock(input, DEFAULT_PR_BODY_SETTINGS, options())!;
    expect(waiting).toContain('Files in this PR: 3, origins pending.');
    expect(waiting).toContain('How it ran: pending');
  });

  it('folds the file table to counts, then the attempt table to this row, then to one line', () => {
    const draw = (fold: PrBlockFold) =>
      renderPrBlock(fullInput(6, 4), DEFAULT_PR_BODY_SETTINGS, { ...options(6), fold })!;
    expect(draw('full')).toContain('| `src/feature/file-5.ts` |');
    expect(draw('files_counted')).not.toContain('file-5.ts');
    expect(draw('files_counted')).toContain('write tool 2 · command 2 · unknown 2');
    expect(draw('files_counted')).toContain('| C |');
    expect(draw('attempts_folded')).toContain('| **B** |');
    expect(draw('attempts_folded')).not.toContain('| C |');
    expect(draw('attempts_folded')).toContain('4 other attempts: 2 succeeded, 2 failed');
    expect(draw('omitted')).toBe(
      PR_BLOCK_START +
        '\nCorral evidence omitted, the body is too long · head 9c41e0a\n' +
        PR_BLOCK_END,
    );
  });
});

describe('locatePrBlock', () => {
  const block = `${PR_BLOCK_START}\n## Testing\n\nNot run\n${PR_BLOCK_END}`;

  it('finds one pair of whole-line markers and reads CRLF as LF', () => {
    const body = `intro\r\n\r\n${block.replaceAll('\n', '\r\n')}\r\nafter\r\n`;
    const found = locatePrBlock(body);
    if (found.kind !== 'one') throw new Error(found.kind);
    expect(found.block).toBe(block);
    expect(body.slice(0, found.start)).toBe('intro\r\n\r\n');
    expect(body.slice(found.end)).toBe('\r\nafter\r\n');
  });

  it('does not read a marker inside a code fence or inside a line as a marker', () => {
    expect(locatePrBlock(`~~~\n${block}\n~~~`).kind).toBe('none');
    expect(locatePrBlock(`see ${PR_BLOCK_START}\ntext ${PR_BLOCK_END}`).kind).toBe('none');
    expect(locatePrBlock('## Summary\n\nno block').kind).toBe('none');
  });

  it.each([
    ['one marker', `${PR_BLOCK_START}\ntext`],
    ['only the end', `text\n${PR_BLOCK_END}`],
    ['a duplicate', `${block}\n\n${block}`],
    ['reversed', `${PR_BLOCK_END}\ntext\n${PR_BLOCK_START}`],
    ['an unknown version', block.replace('start v1', 'start v2')],
    ['no version', `<!-- corral:evidence:start -->\ntext\n${PR_BLOCK_END}`],
  ])('reads %s as broken', (_name, body) => {
    expect(locatePrBlock(body).kind).toBe('broken');
    expect(
      planPrBody({
        body,
        input: fullInput(),
        settings: DEFAULT_PR_BODY_SETTINGS,
        ...options(),
        whenMissing: 'insert',
      }),
    ).toEqual({ kind: 'skip', reason: 'section_removed' });
  });
});

describe('planPrBody', () => {
  const request = (body: string, fileCount = 3, others = 2) => ({
    body,
    input: fullInput(fileCount, others),
    settings: DEFAULT_PR_BODY_SETTINGS,
    ...options(fileCount),
  });

  it('leaves a body without markers alone unless asked to insert', () => {
    const body = '## Summary\n\n사람이 쓴 글\n';
    expect(planPrBody(request(body))).toEqual({ kind: 'skip', reason: 'no_markers' });
    const plan = planPrBody({ ...request(body), whenMissing: 'insert' });
    if (plan.kind !== 'write') throw new Error(plan.kind);
    expect(plan.fold).toBe('full');
    expect(plan.body).toBe(`${body}\n${plan.block}`);
    expect(planPrBody({ ...request(plan.body), whenMissing: 'insert' }).kind).toBe('same');
  });

  it('rewrites only between the markers and keeps the text around them byte for byte', () => {
    const old = `${PR_BLOCK_START}\nold head\n${PR_BLOCK_END}`;
    const before = `## Summary\r\n\r\n사람 글 ${TOKEN}\r\n\r\n`;
    const after = '\r\n\r\nReviewed by 한 사람\r\n';
    const plan = planPrBody(request(before + old.replaceAll('\n', '\r\n') + after));
    if (plan.kind !== 'write') throw new Error(plan.kind);
    expect(plan.body).toBe(before + plan.block + after);
    expect(plan.digest).toBe(prBlockDigest(plan.block));
  });

  it('says same for the same input twice, also when the stored body uses CRLF', () => {
    const block = renderPrBlock(fullInput(), DEFAULT_PR_BODY_SETTINGS, options())!;
    expect(planPrBody(request(`x\n\n${block}\n`)).kind).toBe('same');
    expect(planPrBody(request(`x\r\n\r\n${block.replaceAll('\n', '\r\n')}\r\n`)).kind).toBe('same');
    expect(prBlockDigest(block.replaceAll('\n', '\r\n'))).toBe(prBlockDigest(block));
  });

  it('skips when every section is off', () => {
    const block = renderPrBlock(fullInput(), DEFAULT_PR_BODY_SETTINGS, options())!;
    expect(planPrBody({ ...request(`x\n\n${block}`), settings: ALL_OFF })).toEqual({
      kind: 'skip',
      reason: 'sections_off',
    });
    expect(planPrBody({ ...request('x'), settings: ALL_OFF, whenMissing: 'insert' })).toEqual({
      kind: 'skip',
      reason: 'sections_off',
    });
  });

  it('folds in order for Korean text near the limit, keeps that text and never throws', () => {
    const size = (fold: PrBlockFold) =>
      utf8Bytes(
        renderPrBlock(fullInput(60, 20), DEFAULT_PR_BODY_SETTINGS, { ...options(60), fold })!,
      );
    const sizes = PrBlockFold.options.map(size);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
    expect(new Set(sizes).size).toBe(4);
    const human = (bytes: number) => {
      const korean = Math.floor((bytes - 2) / 3);
      return `${'가'.repeat(korean) + 'a'.repeat(bytes - 2 - korean * 3)}\n\n`;
    };
    for (const [index, fold] of PrBlockFold.options.entries()) {
      const text = human(PR_BODY_LIMIT_BYTES - sizes[index]!);
      const plan = planPrBody({ ...request(text, 60, 20), whenMissing: 'insert' });
      if (plan.kind !== 'write') throw new Error(plan.kind);
      expect(plan.fold).toBe(fold);
      expect(plan.body.startsWith(text)).toBe(true);
      expect(utf8Bytes(plan.body)).toBe(PR_BODY_LIMIT_BYTES);
    }
    const tight = human(PR_BODY_LIMIT_BYTES - sizes[3]! + 1);
    expect(planPrBody({ ...request(tight, 60, 20), whenMissing: 'insert' })).toEqual({
      kind: 'skip',
      reason: 'no_room',
    });
    expect(planPrBody({ ...request('가'.repeat(40_000), 60, 20), whenMissing: 'insert' })).toEqual({
      kind: 'skip',
      reason: 'no_room',
    });
  });
});

describe('the helpers', () => {
  it('counts UTF-8 bytes by code point', () => {
    const cases: [string, number][] = [
      ['', 0],
      ['abc', 3],
      ['é', 2],
      ['가나다', 9],
      ['😀', 4],
      [`a${String.fromCharCode(0xd800)}b`, 5],
    ];
    for (const [text, bytes] of cases) expect(utf8Bytes(text)).toBe(bytes);
  });

  it('makes marker text in a value unreadable as a marker', () => {
    const text = neutralizePrMarkers(`a\n${PR_BLOCK_START}\nb\n${PR_BLOCK_END}`);
    expect(locatePrBlock(text).kind).toBe('none');
    expect(neutralizePrMarkers('plain')).toBe('plain');
  });
});

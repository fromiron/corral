import {
  PR_BLOCK_END,
  PR_BLOCK_START,
  type PrBlockInput,
  type PrBodySettings,
  type PrOpenVia,
  pullRequestSections,
} from '@corral/contracts';
import { renderPrBlock } from '@corral/core';

const START_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const END_TREE = '7d1f0c2a9b3e4f5a6b7c8d9e0f1a2b3c4d5e6f70';
const HEAD_SHA = '9c41e0a5d2b84f6e8a1c3d5f7b9e0a2c4d6f8b1e';
const observed = { level: 'observed' } as const;

export const SAMPLE_PR_PATHS = ['src/upload/retry.ts', 'src/upload/log.ts', 'test/retry.test.ts'];
export const SAMPLE_RENDER = { headSha: HEAD_SHA, prPaths: SAMPLE_PR_PATHS, fold: 'full' } as const;
export const SAMPLE_SUMMARY = [
  '## Summary',
  '',
  '- Retry a failed upload once before reporting it',
  '- Show the retry in the upload log',
].join('\n');
export const SAMPLE_DECISION = [
  '## Decision',
  '',
  'An upload survives one transient failure without a second request.',
  '',
  'Acceptance criteria:',
  '',
  '- A 502 on the first try is retried once',
  '',
  'Rejected alternatives:',
  '',
  '- Retry until the upload succeeds',
].join('\n');

export const SAMPLE_INPUT: PrBlockInput = {
  v: 1,
  asOf: '2026-12-10T09:42:00.000Z',
  testing: {
    state: 'ready',
    value: {
      tree: END_TREE,
      checks: [
        { label: 'unit', verdict: 'passed', elsewhere: null },
        { label: 'typecheck', verdict: 'passed', elsewhere: null },
        { label: 'e2e', verdict: 'not_run', elsewhere: 'passed' },
      ],
    },
  },
  proofBrief: {
    state: 'ready',
    value: {
      brief: { baseTree: START_TREE, headTree: END_TREE },
      comparison: { baseTree: START_TREE, headTree: END_TREE },
      criteria: { count: 2, reviewFindings: 0, counterFindings: 1, status: { kind: 'observed' } },
      checks: [
        { label: 'unit', base: 'fail', head: 'pass', change: 'fixed' },
        { label: 'typecheck', base: 'pass', head: 'pass', change: 'unchanged' },
      ],
      visual: {
        status: { kind: 'observed' },
        scenarios: [{ scenarioId: 'upload-log', status: { kind: 'observed' } }],
        pairs: [
          {
            scenarioId: 'upload-log',
            scenarioRevision: 1,
            width: 1280,
            height: 800,
            theme: 'light',
            observed: true,
          },
        ],
      },
      captures: null,
    },
  },
  attempt: {
    state: 'ready',
    value: {
      this: {
        label: 'B',
        model: 'deepseek-v4',
        driver: { kind: 'corral' },
        runId: 'run_7f3a',
        status: 'succeeded',
        checks: { passed: 2, failed: 0, inconclusive: 0, running: 0, notRun: 1 },
        files: 3,
        claims: { contradicted: 0, unbacked: 1 },
      },
      others: [
        {
          label: 'A',
          model: 'glm-5',
          driver: { kind: 'corral' },
          runId: 'run_7f39',
          status: 'succeeded',
          checks: { passed: 1, failed: 1, inconclusive: 0, running: 0, notRun: 1 },
          files: 4,
          claims: { contradicted: 1, unbacked: 0 },
        },
        {
          label: 'C',
          model: 'gpt-5.2-codex',
          driver: { kind: 'acp', preset: 'codex-acp' },
          runId: 'run_7f3b',
          status: 'failed',
          checks: null,
          files: null,
          claims: null,
        },
      ],
      group: {
        total: 3,
        origin: 'multi_model',
        sameRequest: true,
        sameStartTree: true,
        startTree: START_TREE,
      },
      endTree: END_TREE,
      headVsEnd: { same: true },
    },
  },
  files: {
    state: 'ready',
    value: [
      {
        path: 'src/upload/retry.ts',
        status: 'added',
        origin: 'write_tool',
        attempt: 'B',
        afterAttempt: false,
      },
      {
        path: 'src/upload/log.ts',
        status: 'modified',
        origin: 'command',
        attempt: 'B',
        afterAttempt: false,
      },
      {
        path: 'test/retry.test.ts',
        status: 'added',
        origin: 'person',
        attempt: null,
        afterAttempt: true,
      },
    ],
  },
  claims: {
    state: 'ready',
    value: [
      { kind: 'tests', status: 'backed', backedBy: ['unit'] },
      { kind: 'behavior', status: 'unbacked', backedBy: [] },
    ],
  },
  howItRan: {
    state: 'ready',
    value: {
      driver: { kind: 'corral' },
      levels: {
        modelRequests: observed,
        context: observed,
        reasoning: observed,
        tools: observed,
        toolArgs: observed,
        commands: observed,
        fileWrites: observed,
        fileReads: observed,
      },
      toolCalls: [
        { basis: 'mode', mode: 'accept_edits', count: 14 },
        { basis: 'approval', mode: 'accept_edits', count: 1 },
      ],
      permissionAnswers: [],
      waitedOnPerson: 1,
    },
  },
  summaryOrigin: {
    source: 'model',
    model: 'deepseek-v4',
    inputCut: false,
    editedBeforeOpen: false,
  },
};

const PARTS = ['attempts', 'files', 'claims', 'howItRan', 'summaryOrigin'] as const;
type PartKey = (typeof PARTS)[number];
type SectionKey = 'testing' | 'proofBrief' | 'evidence' | 'decisionOnOneClick';

export interface SamplePart {
  key: PartKey | null;
  on: boolean;
  lines: string[];
}
export interface SampleSection {
  id: string;
  name: string;
  tail: string;
  key: SectionKey | null;
  on: boolean;
  parts: SamplePart[];
}

export function prBlockInner(block: string | null): string {
  return (block ?? '')
    .split('\n')
    .filter((line) => line !== PR_BLOCK_START && line !== PR_BLOCK_END)
    .join('\n');
}

function headed(markdown: string) {
  return [...pullRequestSections(markdown)].map(({ start, end, name }) => {
    const [heading = '', ...lines] = markdown.slice(start, end).split('\n');
    const [title = '', ...rest] = heading.replace(/^ {0,3}#{1,2}[ \t]+/, '').split(' · ');
    return { id: name.split(' · ')[0] ?? name, name: title, tail: rest.join(' · '), lines };
  });
}

const BLOCK_KEYS: Record<string, 'testing' | 'proofBrief' | 'evidence'> = {
  testing: 'testing',
  'proof brief': 'proofBrief',
  'corral evidence': 'evidence',
};

function evidenceLines(settings: PrBodySettings) {
  const block = prBlockInner(renderPrBlock(SAMPLE_INPUT, settings, SAMPLE_RENDER));
  return headed(block).find((section) => section.id === 'corral evidence')?.lines ?? [];
}

function evidenceParts(settings: PrBodySettings, lines: string[]): SamplePart[] {
  const ranges = PARTS.map((key) => {
    if (!settings[key]) return { key, from: 0, to: 0 };
    const without = evidenceLines({ ...settings, [key]: false });
    const room = Math.min(lines.length, without.length);
    let from = 0;
    while (from < room && lines[from] === without[from]) from++;
    let kept = 0;
    while (kept < room - from && lines.at(-1 - kept) === without.at(-1 - kept)) kept++;
    let to = lines.length - kept;
    while (from < to && !lines[from]?.trim()) from++;
    while (to > from && !lines[to - 1]?.trim()) to--;
    return { key, from, to };
  });
  const drawn = ranges.filter((range) => range.to > range.from);
  const ordered = drawn.every((range, at) => at === 0 || (drawn[at - 1]?.to ?? 0) <= range.from);
  if (!ordered)
    return [
      { key: null, on: true, lines },
      ...PARTS.map((key) => ({ key, on: settings[key], lines: [] })),
    ];
  return [
    { key: null, on: true, lines: lines.slice(0, drawn[0]?.from ?? lines.length) },
    ...ranges.map(({ key, from, to }) => {
      const at = drawn.findIndex((range) => range.key === key);
      const until = at < 0 ? to : (drawn[at + 1]?.from ?? lines.length);
      return { key, on: settings[key], lines: at < 0 ? [] : lines.slice(from, until) };
    }),
  ];
}

export function samplePrBody(settings: PrBodySettings, via: PrOpenVia): SampleSection[] {
  const every = { ...settings, testing: true, proofBrief: true, evidence: true };
  const shape = headed(prBlockInner(renderPrBlock(SAMPLE_INPUT, every, SAMPLE_RENDER)));
  const drawn = headed(prBlockInner(renderPrBlock(SAMPLE_INPUT, settings, SAMPLE_RENDER)));
  const [summary] = headed(SAMPLE_SUMMARY);
  const [decision] = headed(SAMPLE_DECISION);
  const plain = (lines: string[]): SamplePart[] => [{ key: null, on: true, lines }];
  return [
    ...(summary ? [{ ...summary, key: null, on: true, parts: plain(summary.lines) }] : []),
    ...(decision
      ? [
          {
            ...decision,
            key: via === 'one_click' ? ('decisionOnOneClick' as const) : null,
            on: via === 'dialog' || settings.decisionOnOneClick,
            parts: plain(decision.lines),
          },
        ]
      : []),
    ...shape.flatMap((section): SampleSection[] => {
      const key = BLOCK_KEYS[section.id];
      if (!key) return [];
      const lines = drawn.find((other) => other.id === section.id)?.lines ?? [];
      return [
        {
          id: section.id,
          name: section.name,
          tail: section.tail,
          key,
          on: settings[key],
          parts: key === 'evidence' ? evidenceParts(settings, lines) : plain(lines),
        },
      ];
    }),
  ];
}

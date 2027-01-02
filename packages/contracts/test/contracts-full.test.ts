import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import commands from '../../../examples/commands.json' with { type: 'json' };
import reviewPass from '../../../examples/review-pass.json' with { type: 'json' };
import reviewRevise from '../../../examples/review-revise.json' with { type: 'json' };
import generatedCommand from '../generated/command.schema.json' with { type: 'json' };
import generatedDecision from '../generated/project-auto-capture-decision-request.schema.json' with {
  type: 'json',
};
import generatedRetry from '../generated/proof-auto-capture-retry-request.schema.json' with {
  type: 'json',
};
import generatedProof from '../generated/proof-brief.schema.json' with { type: 'json' };
import generatedReview from '../generated/review-submission.schema.json' with { type: 'json' };
import generatedEvent from '../generated/run-event.schema.json' with { type: 'json' };
import secretResponse from '../generated/secret-response.schema.json' with { type: 'json' };
import generatedWorkRequest from '../generated/work-request.schema.json' with { type: 'json' };
import {
  generateJsonSchemas,
  ProjectAutoCaptureDecisionRequestSchema,
  ProofAutoCaptureRetryRequestSchema,
  ProofBriefView,
  ProofCaptureCandidate,
  PublicProofBriefView,
  ReviewSubmission,
  RUN_EVENT_TYPES,
  RunCommand,
  RunEvent,
  SecretResponseSubmission,
  ShowScreensArgs,
} from '../src/index.ts';

function compiler() {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats.default(ajv);
  return ajv;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const mutate = (base: unknown, change: (doc: any) => void) => {
  const doc = clone(base) as any;
  change(doc);
  return doc;
};

function expectParity(
  generated: object,
  zod: { safeParse(v: unknown): { success: boolean } },
  cases: [string, unknown, boolean][],
) {
  const generatedCheck = compiler().compile(generated);
  for (const [name, doc, valid] of cases) {
    expect(generatedCheck(doc), `generated: ${name}`).toBe(valid);
    expect(zod.safeParse(doc).success, `zod: ${name}`).toBe(valid);
  }
}

it('enforces one-line NUL-free secret values on both sides of the wire', () => {
  const provide = (value: string) => ({
    commandId: 'provide',
    requestId: 'request',
    expectedRevision: 1,
    decision: 'provide',
    values: { TOKEN: value },
  });
  expectParity(secretResponse, SecretResponseSubmission, [
    ['single line', provide('value'), true],
    ['embedded NUL', provide('a\0b'), false],
    ['embedded newline', provide('a\nb'), false],
  ]);
});

describe('automatic visual capture', () => {
  const scopeHash = 'a'.repeat(64);
  const recipe = { command: 'pnpm dev', cwd: '.', preparation: 'pnpm_frozen' };
  const offer = {
    candidateId: 'option_1',
    scenarioName: 'Login',
    route: '/login',
    viewports: ['Desktop', 'Mobile'],
    recipe,
    scopeHash,
  };

  const baseTree = 'a'.repeat(40);
  const headTree = 'b'.repeat(40);
  const provenance = { kind: 'unavailable', reason: 'not_run' };
  const viewport = { label: 'Desktop', width: 1440, height: 900 };
  const image = { width: 1440, height: 900, provenance };
  const pair = {
    baseTree,
    headTree,
    scenarioId: 'login',
    scenarioRevision: 1,
    viewport,
    theme: 'light',
    base: { ...image, captureId: 'before' },
    head: { ...image, captureId: 'after' },
    provenance,
  };
  const saved = {
    sessionId: 's1',
    baseTree,
    headTree,
    latestVerdict: null,
    overallProvenance: provenance,
    criteriaMatrix: {
      kind: 'criteria_matrix',
      rows: [],
      unlinkedChecks: [],
      latestVerdict: null,
      provenance,
    },
    checksCompare: { kind: 'checks_compare', rows: [], provenance },
    visualCompare: { kind: 'visual_compare', pairs: [pair], provenance },
    extraBlocks: [],
  };

  it('accepts a static HTML candidate with a nonempty command marker', () => {
    const candidate = {
      id: 'static_1',
      source: 'static',
      command: 'static',
      route: '/index.html',
      routeSource: 'direct_file',
      viewports: [viewport],
      themes: ['light'],
      readiness: { kind: 'selector', value: 'body', timeoutMs: 1000 },
    };
    expect(ProofCaptureCandidate.parse(candidate)).toEqual(candidate);
    expect(ProofCaptureCandidate.safeParse({ ...candidate, command: '' }).success).toBe(false);
  });

  it('validates route discovery and blocked request counts in captured briefs', () => {
    const withPair = (routeSource: string, blockedExternalRequests: number) => ({
      ...saved,
      visualCompare: {
        ...saved.visualCompare,
        pairs: [{ ...pair, routeSource, blockedExternalRequests }],
      },
    });
    const staticOffer = {
      ...offer,
      route: '/index.html',
      routeSource: 'direct_file',
      recipe: { source: 'static', command: 'static', cwd: '.', preparation: null },
    };
    const idle = { state: 'ask', revision: 0, status: 'idle' };
    expectParity(generatedProof, ProofBriefView, [
      ['static offer', { ...saved, autoCapture: { ...idle, offer: staticOffer } }, true],
      [
        'request a route',
        {
          ...saved,
          autoCapture: { ...idle, routeSource: 'home_fallback', needsRoutePrompt: true },
        },
        true,
      ],
      ['blocked requests', withPair('agent_navigation', 2), true],
      ['no blocked requests', withPair('component_import', 0), true],
      ['unknown route source', withPair('unknown', 0), false],
      ['negative count', withPair('configured', -1), false],
      ['fractional count', withPair('saved_route', 1.5), false],
    ]);
  });

  it('limits reference images to eight and excludes them from public briefs', () => {
    const reference = {
      evidenceId: 'evidence_1',
      url: 'http://proof.test/login',
      route: '/login',
      runId: 'run_1',
      recordedAt: '2026-01-01T00:00:00Z',
    };
    const brief = { ...saved, referenceImages: [reference] };
    expectParity(generatedProof, ProofBriefView, [
      ['reference image', brief, true],
      ['too many images', { ...saved, referenceImages: Array(9).fill(reference) }, false],
      ['external route', { ...saved, referenceImages: [{ ...reference, route: '//host' }] }, false],
    ]);
    expect(PublicProofBriefView.safeParse(brief).success).toBe(false);
  });

  it('reads saved captures unchanged and keeps approval details out of public briefs', () => {
    const pending = { ...saved, autoCapture: { state: 'ask', revision: 0, status: 'idle', offer } };
    const changed = {
      ...pending,
      visualCompare: { ...saved.visualCompare, pairs: [{ ...pair, stability: 'unstable' }] },
      autoCapture: {
        ...pending.autoCapture,
        state: 'approved',
        revision: 1,
        offer: {
          ...offer,
          changedReasons: ['command_changed'],
          previousRecipe: { ...recipe, command: 'pnpm preview' },
        },
      },
    };
    const failed = {
      ...saved,
      visualCompare: { ...saved.visualCompare, pairs: [], failureStage: 'install' },
      autoCapture: {
        state: 'approved',
        revision: 1,
        status: 'failed',
        failureStage: 'install',
        canRetry: true,
      },
    };
    expect(ProofBriefView.parse(saved)).toEqual(saved);
    expectParity(generatedProof, ProofBriefView, [
      ['initial offer', pending, true],
      [
        'the host describes an install with changing dependency inputs',
        mutate(changed, (b) => {
          b.autoCapture.offer.changedReasons = ['dependencies_changed'];
          b.autoCapture.offer.recipe = {
            source: 'suggested',
            command: 'python3 app.py',
            cwd: 'shop',
            preparation: null,
            installCommand: 'pip install -r requirements.txt',
            installCwd: 'shop',
            installMayUseNetwork: true,
            installMayRunCode: true,
            dependencyFiles: ['shop/requirements.txt'],
          };
        }),
        true,
      ],
      ['changed recipe and unstable pair', changed, true],
      ['failed preparation', failed, true],
      ['approved without drift', mutate(pending, (b) => (b.autoCapture.state = 'approved')), false],
      ['offer after opting out', mutate(pending, (b) => (b.autoCapture.state = 'off')), false],
      [
        'unsupported preparation',
        mutate(pending, (b) => (b.autoCapture.offer.recipe.preparation = 'other')),
        false,
      ],
    ]);
    expect(PublicProofBriefView.safeParse(saved).success).toBe(true);
    expect(PublicProofBriefView.safeParse(pending).success).toBe(false);
  });

  it('replays observed roles and eight steps without exposing those privileges through show_screens', () => {
    const step = { kind: 'click', role: 'DisclosureTriangle', name: 'Orders' };
    const screen = {
      route: '/orders',
      focus: 'Total',
      reason: 'New amount',
      files: [],
      actions: Array(8).fill(step),
    };
    const check = (actions: unknown[]) => ({
      ...saved,
      visualCompare: {
        ...saved.visualCompare,
        pairs: [{ ...pair, screen: { ...screen, actions } }],
      },
    });
    expectParity(generatedProof, ProofBriefView, [
      ['host-replayed menu', check(screen.actions), true],
      ['over step budget', check([...screen.actions, step]), false],
      ['no selectors', check([{ ...step, selector: 'summary' }]), false],
    ]);
    const focusTarget = { role: 'heading', name: 'Total' };
    expect(
      ShowScreensArgs.safeParse({ screens: [{ ...screen, actions: [], focusTarget }] }).success,
    ).toBe(true);
    expect(
      ShowScreensArgs.safeParse({
        screens: [{ ...screen, actions: [], focusTarget: { ...focusTarget, selector: 'h1' } }],
      }).success,
    ).toBe(false);
    for (const actions of [[step], Array(6).fill({ ...step, role: 'button' })])
      expect(ShowScreensArgs.safeParse({ screens: [{ ...screen, actions }] }).success).toBe(false);
  });

  it('binds approval to the proposed scope and all decisions to the last seen revision', () => {
    const decision = { operationId: 'op_1', expectedRevision: 0 };
    const approve = {
      ...decision,
      action: 'approve',
      expectedHash: scopeHash,
      sessionId: 's1',
      candidateId: offer.candidateId,
    };
    expectParity(generatedDecision, ProjectAutoCaptureDecisionRequestSchema, [
      ['approval', approve, true],
      ['run only', { ...approve, action: 'allow_once', runId: 'r1', guidedScreens: false }, true],
      ['unbound once', { ...approve, action: 'allow_once' }, false],
      ['dismiss', { ...decision, action: 'dismiss', sessionId: 's1', runId: 'r1' }, true],
      ['unbound dismiss', { ...decision, action: 'dismiss', sessionId: 's1' }, false],
      ['explicit sharing', { ...approve, guidedScreens: true }, true],
      [
        'scoped setting',
        { ...decision, action: 'guidance', expectedHash: scopeHash, guidedScreens: false },
        true,
      ],
      ['unscoped setting', { ...decision, action: 'guidance', guidedScreens: true }, false],
      ['missing hash', mutate(approve, (d) => delete d.expectedHash), false],
      ['missing session', mutate(approve, (d) => delete d.sessionId), false],
      ['missing candidate', mutate(approve, (d) => delete d.candidateId), false],
      ['client-supplied recipe', { ...approve, recipe }, false],
      ['decline', { ...decision, action: 'decline' }, true],
      ['off', { ...decision, action: 'off' }, true],
      ['no revision', { operationId: 'op_1', action: 'off' }, false],
    ]);
  });

  it('allows a retry to override only the local route', () => {
    const retry = { operationId: 'op_2' };
    expectParity(generatedRetry, ProofAutoCaptureRetryRequestSchema, [
      ['retry', retry, true],
      ['route for a run', { ...retry, runId: 'run_1', route: '/settings?tab=account' }, true],
      ['external route', { ...retry, route: '//example.org' }, false],
      ['command override', { ...retry, command: 'pnpm start' }, false],
    ]);
  });
});

describe('command contract', () => {
  const patch = commands.find((c) => c.type === 'patch') as object;
  it('accepts every example command and rejects malformed ones in both validators', () => {
    expectParity(generatedCommand, RunCommand, [
      ...commands.map((c): [string, unknown, boolean] => [c.commandId, c, true]),
      [
        'patch without expectedControlRevision',
        mutate(patch, (c) => delete c.expectedControlRevision),
        false,
      ],
      [
        'permission expansion through patch',
        mutate(patch, (c) => (c.payload.allowedTools = ['shell'])),
        false,
      ],
      [
        'execution_future with nothing to change',
        mutate(patch, (c) => delete c.payload.modelProfile),
        false,
      ],
      [
        'run_limits with no changes',
        { ...clone(patch), payload: { kind: 'run_limits', changes: {} } },
        false,
      ],
      ['unknown command type', mutate(commands[0], (c) => (c.type = 'shell')), false],
      [
        'cancel with an unknown scope',
        mutate(commands[7], (c) => (c.payload.scope = { kind: 'node', nodeId: 'x' })),
        false,
      ],
      [
        'approval decision outside the enum',
        mutate(commands[8], (c) => (c.payload.decision = 'maybe')),
        false,
      ],
    ]);
  });
});

describe('independent review contract', () => {
  it('a revise verdict without findings is not a valid review', () => {
    expectParity(generatedReview, ReviewSubmission, [
      ['review-pass', reviewPass, true],
      ['review-revise', reviewRevise, true],
      ['revise without findings', mutate(reviewRevise, (r) => (r.findings = [])), false],
      ['unknown verdict', mutate(reviewPass, (r) => (r.verdict = 'approve')), false],
      ['extra field', mutate(reviewPass, (r) => (r.score = 10)), false],
    ]);
  });
});

describe('event contract', () => {
  it('publishes exactly one payload schema per runtime event type', () => {
    const types = generatedEvent.oneOf.map((variant) => {
      expect(variant.required).toEqual(expect.arrayContaining(['type', 'payload']));
      expect(variant.properties.payload).toBeDefined();
      return variant.properties.type.const;
    });
    expect(types.sort()).toEqual([...new Set(RUN_EVENT_TYPES)].sort());
  });

  it('checks the envelope and payload together for each event type', () => {
    const generated = compiler().compile(generatedEvent);
    const base = {
      schemaVersion: '0.1',
      eventId: 'evt_0001',
      runId: 'run_0001',
      runSeq: 1,
      recordedAt: '2026-10-15T00:00:00.000Z',
      actor: { kind: 'runtime', id: 'coordinator' },
      causedByEventIds: [],
    };
    const samples = [
      {
        type: 'directive.requeued',
        payload: {
          directiveId: 'directive_1',
          modelCallId: 'call_1',
          interruptDirectiveId: 'directive_2',
        },
      },
      {
        type: 'run.interrupted',
        payload: { previousStatus: 'running', backendSessionId: 'proc_1' },
      },
      {
        type: 'cancel.requested',
        payload: {
          scope: { kind: 'execution', executionId: 'exec_1' },
          fenceSeq: 9,
          reason: 'user',
        },
      },
      {
        type: 'limit.reached',
        payload: { limitKind: 'spawns', used: 12, max: 12 },
      },
      {
        type: 'run.started',
        payload: {
          requestId: 'request_1',
          round: 1,
          specHash: 'f'.repeat(64),
          inputHash: 'c'.repeat(64),
          meetingHandoff: {
            sourceSessionId: 'meeting_1',
            targetSessionId: 'session_1',
            commandId: 'handoff_1',
            decisionVersionId: 'decision_1',
          },
          permissionMode: 'ask',
          permissionModeSource: 'request',
          mode: 'mock',
          modelProfiles: [{ profile: 'acp', provider: null, modelId: null, auth: 'external_acp' }],
          limits: {
            maxSpawns: 2,
            maxModelConcurrency: 1,
            maxQuestions: 0,
            maxDelegationDepth: 1,
            questionTimeoutMs: 1000,
          },
        },
      },
      {
        type: 'execution.created',
        payload: {
          purpose: 'inspect',
          name: 'Find evidence',
          executionId: 'exec_2',
          parentExecutionId: 'exec_1',
          taskId: 'task_2',
          attemptNo: 1,
          depth: 1,
          modelProfile: 'custom-one',
        },
      },
    ];
    for (const sample of samples) {
      const event = { ...base, ...sample };
      expect(RunEvent.safeParse(event).success, sample.type).toBe(true);
      expect(generated(event), sample.type).toBe(true);
      const wrong = { ...event, payload: { ...event.payload, unexpected: true } };
      expect(RunEvent.safeParse(wrong).success, `${sample.type} extra field`).toBe(false);
      expect(generated(wrong), `${sample.type} extra field (generated)`).toBe(false);
      if (sample.type === 'run.started') {
        const unbound = mutate(event, (e) => delete e.payload.meetingHandoff.targetSessionId);
        expect(RunEvent.safeParse(unbound).success).toBe(false);
        expect(generated(unbound)).toBe(false);
      }
    }
  });
});

describe('codegen', () => {
  it('generated JSON Schema files are up to date with the Zod source', () => {
    const fresh = generateJsonSchemas();
    expect(fresh['command.schema.json']).toEqual(generatedCommand);
    expect(fresh['work-request.schema.json']).toEqual(generatedWorkRequest);
    expect(fresh['run-event.schema.json']).toEqual(generatedEvent);
    expect(fresh['review-submission.schema.json']).toEqual(generatedReview);
  });
});

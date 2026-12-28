import {
  type CreateRunRequest,
  canonicalJson,
  type EvalExpectation,
  EvalSuiteDocument,
  type EvalSuiteGroup,
  type EventOf,
  TERMINAL_WORK_PHASES,
  ToolEvalGroup,
  UserAnswerFile,
  UserInputRequest,
  validUserAnswers,
  type WorkRequest,
} from '@corral/contracts';
import type { StartRunResult } from './coordinator.ts';
import type { RunProjection } from './projection.ts';
import { type RuntimeTransport, waitForProjection } from './transport.ts';
import { usageTotals } from './usage.ts';

// Headless runs and the variant comparison harness (roadmap Core-③, product contract §1.3 and §12).
// A headless run never decides for a person: when it would wait for an approval it is cancelled
// and reported as needing a person. User questions instead return a needs_input record.
// The owner of the runtime remains responsible for shutdown or further answers.

export interface EvaluationSignal {
  readonly aborted: boolean;
  throwIfAborted(): void;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

const ENDED = new Set(['succeeded', 'failed', 'cancelled', 'interrupted']);

export interface ExecResult {
  runId: string;
  status: string;
  /** Only a person can continue this request. */
  needsUser: boolean;
  /** Private question bodies for the caller; never included in public events. */
  pendingInput?: {
    requestId: string;
    executionId: string;
    attemptNo: number;
    schemaHash: string;
    deadline: string;
    request: UserInputRequest;
  }[];
  reason: string | null;
  output: string | null;
  wallMs: number;
  modelCalls: number;
  outputTokens: number;
  /** Model requests that ended without reported output usage. */
  unknownCalls: number;
  executions: number;
  candidateOutput: string | null;
  requestId: string | null;
  specHash: string | null;
  metricsComplete: boolean;
  modelRetries: number | null;
  executionRestarts: number;
  repairRounds: number;
  humanRequests: number | null;
  harnessHashes: string[];
  toolsExecuted: string[];
  toolStarts: Record<string, number> | null;
  toolDispatches: Record<string, number> | null;
  serverMissingFallbacks: number | null;
  inputTokens: number | null;
  skillEvidence: {
    bound: string[];
    read: string[];
    delivered: string[] | null;
    payloads: number | null;
    payloadBytes: number | null;
    procedureAdherence: null;
  };
}

let commands = 0;
const commandId = () => `cmd_exec_${Date.now().toString(36)}_${++commands}`;

export interface EvaluationTransport extends RuntimeTransport {
  startEvaluation(request: CreateRunRequest, toolGroup?: ToolEvalGroup): Promise<StartRunResult>;
}

interface WorkWait {
  signal: EvaluationSignal;
  waitForChange: () => Promise<void>;
  newCommandId: () => string;
  approval: 'leave' | 'cancel' | 'watch';
  onApproval?: () => void;
}

export async function afterWorkRound(
  transport: RuntimeTransport,
  requestId: string,
  runId: string,
  options: WorkWait,
): Promise<{ work: WorkRequest; nextRunId?: string; needsApproval: boolean }> {
  let needsApproval = false;
  for (;;) {
    const work = await transport.getWorkRequest(requestId);
    const index = work?.runIds.indexOf(runId) ?? -1;
    if (!work || index < 0) throw new Error('Work request unavailable.');
    const nextRunId = work.runIds[index + 1];
    if (nextRunId || TERMINAL_WORK_PHASES.has(work.phase))
      return { work, nextRunId, needsApproval };
    let stop = options.signal.aborted;
    if (!stop && work.phase === 'awaiting_approval' && !work.approval?.decision) {
      if (!needsApproval) options.onApproval?.();
      needsApproval = true;
      if (options.approval === 'leave') return { work, needsApproval };
      stop = options.approval === 'cancel';
    }
    if (stop && work.phase !== 'stopping') {
      const receipt = await transport.controlWork({
        action: 'stop',
        requestId,
        runId,
        revision: work.revision,
        commandId: options.newCommandId(),
      });
      if (receipt.status === 'rejected' && receipt.error?.code !== 'REVISION_CONFLICT')
        throw new Error('Work cancellation was rejected.');
    }
    await options.waitForChange();
  }
}

export async function executeOnce(
  transport: RuntimeTransport,
  request: Pick<CreateRunRequest, 'brief' | 'choice' | 'harness'>,
  mode: 'mock' | 'live',
  {
    signal,
    waitForChange,
    sessionId,
    answers = [],
    stopOnInput = false,
    keepWaiting = false,
    newCommandId = commandId,
    onStart,
    wallNow = Date.now,
    now = Date.now,
    start = (input) => transport.startRun(input),
  }: {
    signal: EvaluationSignal;
    waitForChange: () => Promise<void>;
    stopOnInput?: boolean;
    keepWaiting?: boolean;
    newCommandId?: () => string;
    start?: (request: CreateRunRequest) => Promise<StartRunResult>;
    onStart?: (runId: string) => void;
    sessionId?: string;
    now?: () => number;
    wallNow?: () => number;
    answers?: UserAnswerFile;
  },
): Promise<ExecResult> {
  signal.throwIfAborted();
  const supplied = UserAnswerFile.parse(answers);
  const started = now();
  const { runId: firstId, receipt } = await start({
    ...request,
    schemaVersion: '0.1',
    commandId: newCommandId(),
    mode,
    ...(sessionId ? { sessionId } : {}),
  });
  if (!firstId)
    throw new Error(
      `run refused: ${receipt.error?.code ?? 'UNKNOWN'} ${receipt.error?.message ?? ''}`,
    );
  let modelRetries = 0,
    humanRequests = 0;
  const harnessHashes = new Set<string>(),
    toolStarts = new Map<string, number>(),
    toolDispatches = new Map<string, number>();
  let serverMissingFallbacks = 0;
  const boundSkills = new Set<string>(),
    readSkills = new Set<string>(),
    deliveredSkills = new Set<string>();
  let payloads = 0,
    payloadBytes = 0,
    measuredPayloads = 0;
  let needsUser = false;
  let pendingInput: ExecResult['pendingInput'];
  let metricsComplete = true;
  let modelCalls = 0,
    outputTokens = 0,
    unknownCalls = 0,
    executions = 0,
    executionRestarts = 0,
    payloadCalls = 0;
  let inputTokens: number | null = 0;
  async function observeRound(runId: string) {
    const cancel = (reason: string) =>
      transport.sendCommand({
        schemaVersion: '0.1',
        commandId: newCommandId(),
        runId,
        type: 'cancel',
        payload: { scope: { kind: 'run' }, reason },
      });
    const onAbort = () => void cancel('interrupted by the user').catch(() => {});
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    let current: RunProjection;
    const tools = new Map<
      string,
      { name: string; started?: true; dispatched?: true; fallback?: true }
    >();
    const pendingQuestions = new Map<string, EventOf<'user_input.requested'>>();
    let observedSeq = 0,
      targetSeq = Number.POSITIVE_INFINITY,
      metricsFailed = false,
      wake = () => {};
    const offMetrics = transport.subscribe(runId, 0, {
      onEvent(event) {
        if (event.runSeq <= observedSeq) return;
        if (event.runSeq !== observedSeq + 1) metricsComplete = false;
        observedSeq = event.runSeq;
        if (event.type === 'model.request_recorded' && event.payload.purpose === 'retry')
          modelRetries += 1;
        if (event.type === 'user_input.requested')
          pendingQuestions.set(event.payload.requestId, event);
        if (event.type === 'user_input.answered' || event.type === 'user_input.closed')
          pendingQuestions.delete(event.payload.requestId);
        if (
          event.type === 'user_input.requested' ||
          event.type === 'approval.requested' ||
          event.type === 'extension.ui_requested'
        )
          humanRequests += 1;
        if (event.type === 'run.started')
          for (const harness of Object.values(event.payload.harnesses ?? {})) {
            harnessHashes.add(harness.snapshotHash);
            for (const resource of harness.resources)
              if (resource.kind === 'skill' && resource.skillName)
                boundSkills.add(resource.skillName);
          }
        if (event.type === 'skill.read') readSkills.add(event.payload.skillName);
        if (event.type === 'model.payload_recorded') {
          payloads++;
          payloadBytes += event.payload.payloadBytes;
          if (event.payload.skills) {
            measuredPayloads++;
            for (const skill of event.payload.skills) deliveredSkills.add(skill.name);
          }
        }
        if (event.type === 'tool.requested' && !tools.has(event.payload.toolCallId))
          tools.set(event.payload.toolCallId, { name: event.payload.name });
        if (
          event.type === 'tool.started' ||
          event.type === 'tool.authorized' ||
          event.type === 'tool.finished'
        ) {
          const tool = tools.get(event.payload.toolCallId);
          if (!tool) metricsComplete = false;
          else if (event.type === 'tool.started' && !tool.started) {
            tool.started = true;
            toolStarts.set(tool.name, (toolStarts.get(tool.name) ?? 0) + 1);
          } else if (event.type === 'tool.authorized' && !tool.dispatched) {
            tool.dispatched = true;
            toolDispatches.set(tool.name, (toolDispatches.get(tool.name) ?? 0) + 1);
          } else if (
            event.type === 'tool.finished' &&
            tool.name === 'lsp_query' &&
            !tool.fallback &&
            event.payload.error === null &&
            event.payload.fallback === 'server_missing'
          ) {
            tool.fallback = true;
            serverMissingFallbacks++;
          }
        }
        if (observedSeq >= targetSeq) wake();
      },
      onError() {
        metricsFailed = true;
        wake();
      },
    });
    try {
      onStart?.(runId);
      for (;;) {
        current = await waitForProjection(
          transport,
          runId,
          (p) => ENDED.has(p.status) || p.status === 'awaiting_user',
        );
        targetSeq = current.lastSeq;
        if (observedSeq < targetSeq && !metricsFailed)
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        if (current.status !== 'awaiting_user') break;
        if (pendingQuestions.size) {
          pendingInput = [];
          for (const event of pendingQuestions.values()) {
            const body = await transport.getArtifactText(runId, event.payload.bodyRef);
            if (!body) throw new Error('the private user question is unavailable');
            const request = UserInputRequest.parse(JSON.parse(body));
            const { requestId, executionId, attemptNo, schemaHash, deadline } = event.payload;
            pendingInput.push({ requestId, executionId, attemptNo, schemaHash, deadline, request });
          }
          const pending = pendingInput[0];
          const answer =
            pending &&
            supplied.find(
              (a) => a.key === pending.request.key && a.schemaHash === pending.schemaHash,
            );
          if (
            pending &&
            answer &&
            Date.parse(pending.deadline) > wallNow() &&
            validUserAnswers(pending.request, answer.answers)
          ) {
            const receipt = await transport.sendCommand({
              schemaVersion: '0.1',
              commandId: newCommandId(),
              runId,
              type: 'answer_user',
              expectedControlRevision: current.controlRevision,
              payload: {
                requestId: pending.requestId,
                executionId: pending.executionId,
                attemptNo: pending.attemptNo,
                schemaHash: pending.schemaHash,
                answers: answer.answers,
              },
            });
            if (receipt.status === 'applied') {
              pendingInput = undefined;
              continue;
            }
          }
          needsUser = true;
          if (stopOnInput) {
            await cancel('evaluation requires a person');
            current = await waitForProjection(transport, runId, (p) => ENDED.has(p.status));
          }
          break;
        }
        needsUser = true;
        if (!keepWaiting) {
          await cancel('headless run needs a person: no automatic approval');
          current = await waitForProjection(transport, runId, (p) => ENDED.has(p.status));
        }
        break;
      }
      targetSeq = current.lastSeq;
      if (observedSeq < targetSeq && !metricsFailed)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
    } catch (error) {
      const receipt = await cancel('evaluation could not record its evidence');
      if (receipt.status !== 'rejected')
        await waitForProjection(transport, runId, (p) => ENDED.has(p.status));
      throw error;
    } finally {
      signal.removeEventListener('abort', onAbort);
      offMetrics();
    }
    metricsComplete &&= !metricsFailed && observedSeq >= targetSeq;
    const usage = usageTotals(current);
    modelCalls += usage.requests;
    outputTokens += usage.outputTokens;
    unknownCalls += usage.unknown;
    executions += current.executionOrder.length;
    executionRestarts += Object.values(current.executions).filter((e) => e.attemptNo > 1).length;
    const calls = Object.values(current.modelCalls);
    payloadCalls += calls.length;
    if (!calls.length) inputTokens = null;
    for (const call of calls) {
      if (call.certainty !== 'reported' || call.usage?.inputTokens == null) inputTokens = null;
      else if (inputTokens !== null) inputTokens += call.usage.inputTokens;
    }
    return current;
  }
  let runId = firstId;
  let projection: RunProjection;
  let work: WorkRequest | undefined;
  for (;;) {
    projection = await observeRound(runId);
    if (!projection.requestId) break;
    if (!ENDED.has(projection.status)) {
      work = (await transport.getWorkRequest(projection.requestId)) ?? undefined;
      break;
    }
    const state = await afterWorkRound(transport, projection.requestId, runId, {
      signal,
      waitForChange,
      newCommandId,
      approval: keepWaiting ? 'leave' : 'cancel',
    });
    if (state.nextRunId) {
      runId = state.nextRunId;
      continue;
    }
    work = state.work;
    if (state.needsApproval) {
      humanRequests++;
      needsUser = true;
    }
    break;
  }
  for (const extra of [...(work?.reviews ?? []), ...(work?.judgements ?? [])]) {
    if ('modelCallId' in extra && !extra.modelCallId) continue;
    modelCalls++;
    if (extra.outputTokens == null) unknownCalls++;
    else outputTokens += extra.outputTokens;
    if (extra.inputTokens == null) inputTokens = null;
    else if (inputTokens !== null) inputTokens += extra.inputTokens;
  }
  const status =
    projection.status === 'succeeded' && work && work.phase !== 'completed'
      ? work.phase
      : projection.status;
  const texts = await Promise.all(
    (projection.output?.artifactVersionIds ?? []).map((id) => transport.getArtifactText(runId, id)),
  );
  const mainId = projection.executionOrder.findLast(
    (id) => projection.executions[id]?.purpose === 'main',
  );
  const main = mainId ? projection.executions[mainId] : undefined;
  const submitted = main && projection.tasks[main.taskId]?.submittedArtifactVersionIds;
  const candidateIds = submitted?.length
    ? submitted
    : Object.values(projection.artifacts)
        .filter((artifact) => artifact.authorExecutionId === mainId)
        .slice(-1)
        .map((artifact) => artifact.artifactVersionId);
  const candidateTexts = await Promise.all(
    candidateIds.map((id) => transport.getArtifactText(runId, id)),
  );
  return {
    runId,
    status: pendingInput ? 'needs_input' : status,
    ...(pendingInput ? { pendingInput } : {}),
    needsUser,
    reason:
      status === 'succeeded' ? projection.statusReason : (work?.reason ?? projection.statusReason),
    output: texts.some((t) => t !== null) ? texts.filter((t) => t !== null).join('\n\n') : null,
    wallMs: Math.round(now() - started),
    modelCalls,
    outputTokens,
    unknownCalls,
    executions,
    candidateOutput: candidateTexts.some((text) => text !== null)
      ? candidateTexts.filter((text) => text !== null).join('\n\n')
      : null,
    requestId: projection.requestId,
    specHash: projection.specHash,
    metricsComplete,
    modelRetries: metricsComplete ? modelRetries : null,
    executionRestarts,
    repairRounds: projection.round - 1,
    humanRequests: metricsComplete ? humanRequests : null,
    harnessHashes: [...harnessHashes],
    toolsExecuted: [...toolStarts.keys()],
    toolStarts: metricsComplete ? Object.fromEntries(toolStarts) : null,
    toolDispatches: metricsComplete ? Object.fromEntries(toolDispatches) : null,
    serverMissingFallbacks: metricsComplete ? serverMissingFallbacks : null,
    inputTokens,
    skillEvidence: {
      bound: [...boundSkills].sort(),
      read: [...readSkills].sort(),
      delivered:
        metricsComplete && measuredPayloads > 0 && measuredPayloads === payloadCalls
          ? [...deliveredSkills].sort()
          : null,
      payloads: metricsComplete ? payloads : null,
      payloadBytes: !metricsComplete || !payloads ? null : payloadBytes,
      procedureAdherence: null,
    },
  };
}

export type EvalSuite = Omit<EvalSuiteDocument, 'schemaVersion'>;

export interface QualityResult {
  finalCorrect: boolean;
  candidateCorrect: boolean | null;
  falsePass: boolean;
  unnecessaryRejection: boolean | null;
}
function matchesExpected(text: string, expected: EvalExpectation): boolean {
  if (expected.kind === 'exact') return text === expected.text;
  if (expected.kind === 'includes') return expected.all.every((part) => text.includes(part));
  try {
    return canonicalJson(JSON.parse(text)) === canonicalJson(expected.value);
  } catch {
    return false;
  }
}
function qualityOf(
  result: ExecResult,
  expected: EvalExpectation | undefined,
): QualityResult | null {
  if (!expected) return null;
  const finalCorrect =
    result.status === 'succeeded' &&
    result.output !== null &&
    matchesExpected(result.output, expected);
  const candidateCorrect =
    result.candidateOutput === null ? null : matchesExpected(result.candidateOutput, expected);
  const rejected = result.status === 'needs_revision';
  return {
    finalCorrect,
    candidateCorrect,
    falsePass: result.status === 'succeeded' && !finalCorrect,
    unnecessaryRejection:
      result.needsUser || (result.status !== 'succeeded' && !rejected) || candidateCorrect === null
        ? null
        : rejected && candidateCorrect,
  };
}

export interface EvalReport {
  mode: 'mock' | 'live';
  comparison?: EvalSuite['comparison'];
  repetitions: number;
  results: (ExecResult & {
    variant: string;
    brief: string;
    phase: 'calibration' | 'holdout';
    group?: EvalSuiteGroup;
    repetition: number;
    quality: QualityResult | null;
    activation: { missing: string[]; forbidden: string[]; passed: boolean } | null;
    workspace?: { sessionId: string; baseCommit: string };
  })[];
  summary: {
    variant: string;
    phase: 'calibration' | 'holdout';
    group?: EvalSuiteGroup;
    quality: {
      expectedRuns: number;
      finalCorrect: number;
      finalAccuracy: number | null;
      falsePasses: number;
      unnecessaryRejections: number;
    };
    activation: { measuredRuns: number; failedRuns: number; missing: number; forbidden: number };
    meanModelRetries: number | null;
    meanExecutionRestarts: number;
    meanRepairRounds: number;
    humanRequests: number | null;
    runs: number;
    succeeded: number;
    needsUser: number;
    failed: number;
    meanModelCalls: number;
    meanOutputTokens: number;
    meanWallMs: number;
    meanExecutions: number;
  }[];
}

const mean = (values: number[]) =>
  values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10 : 0;

function variantOrder({ comparison, variants }: EvalSuite, repetitions: number) {
  const rounds = Array.from({ length: repetitions }, (_, i) => i + 1);
  if (comparison !== 'tool_access')
    return variants.flatMap((variant) =>
      rounds.map((repetition) => ({ variant, repetition, toolGroup: undefined })),
    );
  return rounds.flatMap((repetition) => {
    const offset = (repetition - 1) % variants.length;
    return [...variants.slice(offset), ...variants.slice(0, offset)].map((variant) => ({
      variant,
      repetition,
      toolGroup: ToolEvalGroup.parse(variant.group),
    }));
  });
}

/** Every variant on every brief, one run at a time (one active run per workspace). */
export async function runSuite(
  transport: EvaluationTransport,
  suite: EvalSuite,
  mode: 'mock' | 'live',
  options: {
    signal: EvaluationSignal;
    waitForChange: () => Promise<void>;
    now?: () => number;
    wallNow?: () => number;
    onResult?: (line: string) => void;
    stopOnInput?: boolean;
    onStart?: (runId: string) => void;
    onCaseResult?: (result: EvalReport['results'][number]) => void;
    prepareWorkspace?: (
      target: NonNullable<EvalSuite['workspace']>,
    ) => Promise<{ sessionId: string; baseCommit: string }>;
  },
): Promise<EvalReport> {
  if (suite.comparison === 'tool_access')
    suite = EvalSuiteDocument.parse({ schemaVersion: '0.1', ...suite });
  if (suite.workspace && !options.prepareWorkspace)
    throw new Error('evaluation workspace provider is required');
  const results: EvalReport['results'] = [];
  const repetitions = suite.repetitions ?? 1;
  const order = variantOrder(suite, repetitions);
  cases: for (const brief of suite.briefs) {
    for (const { variant, repetition, toolGroup } of order) {
      if (options.signal.aborted) break cases;
      const workspace = suite.workspace
        ? await options.prepareWorkspace?.(suite.workspace)
        : undefined;
      if (suite.workspace && workspace?.baseCommit !== suite.workspace.baseCommit)
        throw new Error('evaluation workspace does not match the pinned commit');
      const result = await executeOnce(
        transport,
        {
          brief: brief.brief,
          choice: variant.choice,
          ...(variant.harness ? { harness: variant.harness } : {}),
        },
        mode,
        {
          ...options,
          start: (request) => transport.startEvaluation(request, toolGroup),
          ...(workspace ? { sessionId: workspace.sessionId } : {}),
        },
      );
      const delivered = result.skillEvidence.delivered;
      const missing =
        brief.skillExpectation && delivered
          ? brief.skillExpectation.required.filter((name) => !delivered.includes(name))
          : [];
      const forbidden =
        brief.skillExpectation && delivered
          ? brief.skillExpectation.forbidden.filter((name) => delivered.includes(name))
          : [];
      const row: EvalReport['results'][number] = {
        ...result,
        ...(workspace ? { workspace } : {}),
        variant: variant.id,
        repetition,
        brief: brief.id,
        phase: brief.phase ?? 'holdout',
        ...(variant.group ? { group: variant.group } : {}),
        quality: qualityOf(result, brief.expected),
        activation:
          brief.skillExpectation && delivered
            ? { missing, forbidden, passed: !missing.length && !forbidden.length }
            : null,
      };
      results.push(row);
      options.onCaseResult?.(row);
      options.onResult?.(
        `${variant.id} × ${brief.id}: ${result.status} · ${result.modelCalls} calls`,
      );
    }
  }
  const summary = suite.variants.flatMap((variant) =>
    [...new Set(suite.briefs.map((brief) => brief.phase ?? 'holdout'))].map((phase) => {
      const rows = results.filter((r) => r.variant === variant.id && r.phase === phase);
      const scored = rows.flatMap((row) => (row.quality ? [row.quality] : [])),
        finalCorrect = scored.filter((row) => row.finalCorrect).length;
      const activations = rows.flatMap((row) => (row.activation ? [row.activation] : []));
      return {
        variant: variant.id,
        phase,
        ...(variant.group ? { group: variant.group } : {}),
        quality: {
          expectedRuns: scored.length,
          finalCorrect,
          finalAccuracy: scored.length ? finalCorrect / scored.length : null,
          falsePasses: scored.filter((row) => row.falsePass).length,
          unnecessaryRejections: scored.filter((row) => row.unnecessaryRejection).length,
        },
        activation: {
          measuredRuns: activations.length,
          failedRuns: activations.filter((row) => !row.passed).length,
          missing: activations.reduce((sum, row) => sum + row.missing.length, 0),
          forbidden: activations.reduce((sum, row) => sum + row.forbidden.length, 0),
        },
        meanModelRetries: rows.some((row) => row.modelRetries === null)
          ? null
          : mean(rows.map((row) => row.modelRetries ?? 0)),
        meanExecutionRestarts: mean(rows.map((row) => row.executionRestarts)),
        meanRepairRounds: mean(rows.map((row) => row.repairRounds)),
        humanRequests: rows.some((row) => row.humanRequests === null)
          ? null
          : rows.reduce((count, row) => count + (row.humanRequests ?? 0), 0),
        runs: rows.length,
        succeeded: rows.filter((r) => r.status === 'succeeded').length,
        needsUser: rows.filter((r) => r.needsUser).length,
        failed: rows.filter((r) => r.status !== 'succeeded' && !r.needsUser).length,
        meanModelCalls: mean(rows.map((r) => r.modelCalls)),
        meanOutputTokens: mean(rows.map((r) => r.outputTokens)),
        meanWallMs: mean(rows.map((r) => r.wallMs)),
        meanExecutions: mean(rows.map((r) => r.executions)),
      };
    }),
  );
  return {
    mode,
    ...(suite.comparison ? { comparison: suite.comparison } : {}),
    repetitions,
    results,
    summary,
  };
}

/** Costs and oracle-scored quality stay separate; calibration never joins holdout. */
export function summaryTable(report: EvalReport): string {
  const head =
    '| variant | phase | runs | succeeded | needs a person | failed | model calls | output tokens | wall ms | executions |';
  const rule = '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|';
  const rows = report.summary.map(
    (s) =>
      `| ${s.variant} | ${s.phase} | ${s.runs} | ${s.succeeded} | ${s.needsUser} | ${s.failed} | ${s.meanModelCalls} | ${s.meanOutputTokens} | ${s.meanWallMs} | ${s.meanExecutions} |`,
  );
  const quality = report.summary.some((row) => row.quality.expectedRuns)
    ? [
        '',
        '| variant | phase | expected tasks | final accuracy | false passes | unnecessary rejections | retries | restarts | repairs | human requests |',
        '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
        ...report.summary.map(
          (row) =>
            `| ${row.variant} | ${row.phase} | ${row.quality.expectedRuns} | ${row.quality.finalAccuracy === null ? 'unmeasured' : `${(row.quality.finalAccuracy * 100).toFixed(1)}%`} | ${row.quality.falsePasses} | ${row.quality.unnecessaryRejections} | ${row.meanModelRetries ?? 'unknown'} | ${row.meanExecutionRestarts} | ${row.meanRepairRounds} | ${row.humanRequests ?? 'unknown'} |`,
        ),
      ]
    : [];
  return [head, rule, ...rows, ...quality].join('\n');
}

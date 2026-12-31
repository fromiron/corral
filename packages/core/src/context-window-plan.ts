import {
  type AgentStartInput,
  type CommandError,
  type ContinuedConversation,
  ConversationLedger,
  type ConversationSummary,
  type ConversationTurn,
  canonicalJson,
  type ModelProfileSnapshot,
  ResourcePath,
  type ReturnCompactionOffer,
  type RunReference,
  type SessionConversation,
} from '@corral/contracts';
import {
  allocateContextWindow,
  contextBudgetLimitsFor,
  contextTextTokens,
  type WindowInputs,
} from '@corral/pi-runtime-port/budget';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import type {
  RunSnapshot,
  RunStore,
  StoredConversationTurn,
  StoredRun,
} from './store/run-store.ts';

export const RETURN_COMPACTION = { restMs: 60 * 60_000, historyTokens: 100_000 };

type FileRef = ConversationLedger['files'][number];
type Source = { turns: StoredConversationTurn[]; omitted: number };

const digest = (value: unknown) => bytesToHex(sha256(utf8ToBytes(canonicalJson(value))));

function windowSourceHash(turns: StoredConversationTurn[], omitted: number) {
  return digest({ turns, omitted });
}

export function boundedConversationCopy({
  throughRunId,
  turns,
  omitted,
  handoff,
  model,
  maxBytes,
  handoffBytes,
}: Source & {
  throughRunId: string;
  handoff?: ContinuedConversation['handoff'];
  model?: ModelProfileSnapshot;
  maxBytes: number;
  handoffBytes?: number;
}):
  | { error: CommandError }
  | { conversation: SessionConversation; provenance: ContinuedConversation } {
  if (handoff && (handoffBytes === undefined || handoffBytes > maxBytes))
    return {
      error: {
        code: 'CAPABILITY_DENIED' as const,
        message: 'the conversation handoff is unavailable at this budget',
      },
    };
  const bytes = (turn: ConversationTurn) =>
    utf8ToBytes(turn.request).length + (turn.answer ? utf8ToBytes(turn.answer).length : 0);
  const cap = maxBytes - (handoffBytes ?? 0);
  let total = turns.reduce((sum, turn) => sum + bytes(turn), 0);
  const source =
    total > cap && model && model.auth !== 'mock'
      ? { windowSourceHash: windowSourceHash(turns, omitted) }
      : {};
  let first = 0;
  let requestOnly = false;
  while (first < turns.length && total > cap) {
    const oldest = turns[first]!;
    if (
      first === turns.length - 1 &&
      oldest.answer !== null &&
      utf8ToBytes(oldest.request).length <= cap
    ) {
      requestOnly = true;
      break;
    }
    total -= bytes(oldest);
    first++;
  }
  const selected = turns.slice(first);
  if (requestOnly)
    selected[0] = { ...selected[0]!, answer: null, answerOmitted: true, artifactVersionId: null };
  const omittedTurns = omitted + first;
  const conversation: SessionConversation = {
    turns: selected.map(({ artifactVersionId: _id, ...turn }) => turn),
    omittedTurns,
  };
  return {
    conversation,
    provenance: {
      throughRunId,
      turns: selected.map(({ runId, artifactVersionId }) => ({ runId, artifactVersionId })),
      omittedTurns,
      contextHash: digest(conversation),
      ...source,
      ...(handoff ? { handoff } : {}),
    },
  };
}

export function planContextWindow(
  model: ModelProfileSnapshot,
  inputs: WindowInputs = { fixed: 0, ledger: 0, repository: 0 },
) {
  const window = model.contextPolicy?.contextWindow ?? model.contextWindow;
  const adaptive = contextBudgetLimitsFor({
    contextWindow: window,
    maxTokens: model.maxOutputTokens,
  });
  const requestHeadroom = model.contextPolicy?.reserveTokens ?? adaptive.requestHeadroom;
  return allocateContextWindow(
    window ? window - requestHeadroom : adaptive.hardLimit,
    requestHeadroom,
    inputs,
  );
}

function rememberReferences(ledger: ConversationLedger, refs: readonly RunReference[]) {
  for (const ref of refs) {
    if (ref.kind === 'file' || ref.kind === 'folder') {
      ledger.files.push({
        path: ref.path,
        ...(ref.kind === 'file' && ref.lines ? { lines: ref.lines } : {}),
      });
    } else if (
      ref.kind === 'text_attachment' &&
      ref.provenance &&
      ['thread', 'issue', 'pull_request', 'code', 'hunk'].includes(ref.provenance.kind)
    ) {
      ledger.pins.push({ name: ref.name, sha256: ref.sha256 });
    }
  }
}

function latest<T>(values: T[], key: (item: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const item of values) {
    const id = key(item);
    seen.delete(id);
    seen.set(id, item);
  }
  return [...seen.values()];
}

const windowScope = (
  sessionId: string,
  model: ModelProfileSnapshot,
  harnessHash: string | null | undefined,
  instructions?: string,
) =>
  digest([
    sessionId,
    'main',
    model,
    harnessHash ?? null,
    ...(instructions && !model.workerIsolation ? [instructions] : []),
  ]);

function latestSummary(store: RunStore, turns: readonly { runId: string }[], scopeHash: string) {
  for (let i = turns.length - 1; i >= 0; i--) {
    const stored = store.getConversationSummary(turns[i]!.runId, scopeHash);
    if (!stored) continue;
    const covered = turns.findIndex((turn) => turn.runId === stored.summary.throughRunId);
    if (covered >= 0 && covered < i) return { ...stored, first: covered + 1 };
  }
  return null;
}

const historyTokens = (turns: readonly ConversationTurn[], summary?: ConversationSummary) =>
  turns.reduce(
    (sum, turn) => sum + contextTextTokens(turn.request) + contextTextTokens(turn.answer ?? ''),
    contextTextTokens(summary?.text ?? ''),
  );

export function returnCompactionOffer(
  store: RunStore,
  run: StoredRun,
  read: () => Source,
): ReturnCompactionOffer | null {
  const { snapshot, projection } = run;
  const model = snapshot.models[snapshot.main.modelProfile];
  if (
    !run.sessionId ||
    !projection.endedAt ||
    snapshot.mode !== 'live' ||
    snapshot.meeting ||
    snapshot.main.externalAgentId ||
    !model
  )
    return null;
  const { turns } = read();
  const scope = windowScope(
    run.sessionId,
    model,
    snapshot.harnesses?.main?.snapshotHash,
    snapshot.projectInstructionsRevision,
  );
  const saved = latestSummary(store, turns, scope);
  const tokens = historyTokens(turns.slice(saved?.first ?? 0), saved?.summary);
  if (tokens < RETURN_COMPACTION.historyTokens) return null;
  return {
    throughRunId: run.runId,
    availableAt: new Date(Date.parse(projection.endedAt) + RETURN_COMPACTION.restMs).toISOString(),
  };
}

export function prepareSessionWindow(
  store: RunStore,
  input: AgentStartInput,
  snapshot: RunSnapshot,
  goal: readonly string[] | undefined,
  read: (sessionId: string, throughRunId: string) => Source,
  draft:
    | ((sessionId: string) => { context: { turns: StoredConversationTurn[] } } | null)
    | undefined,
) {
  if (
    !input.sessionId ||
    input.mode !== 'live' ||
    input.agent.externalAgentId ||
    input.purpose !== 'main' ||
    input.item ||
    input.resumeContext ||
    input.meeting ||
    (!input.conversation && (snapshot.providerHandoff || !snapshot.continuationTarget))
  )
    return;
  const references = snapshot.requestReferences ?? [];
  let conversation: SessionConversation = input.conversation ?? { turns: [], omittedTurns: 0 };
  const origin = snapshot.conversation;
  let missingSource = false;
  if (origin?.windowSourceHash) {
    const session = store.getRun(origin.throughRunId)?.sessionId;
    let source = session ? read(session, origin.throughRunId) : undefined;
    if (!source || windowSourceHash(source.turns, source.omitted) !== origin.windowSourceHash) {
      const saved = draft?.(input.sessionId)?.context.turns;
      source =
        saved && windowSourceHash(saved, 0) === origin.windowSourceHash
          ? { turns: saved, omitted: 0 }
          : undefined;
    }
    if (source)
      conversation = {
        turns: source.turns.map(({ artifactVersionId: _id, ...turn }) => turn),
        omittedTurns: source.omitted,
      };
    else missingSource = true;
  }
  const scopeHash = windowScope(
    input.sessionId,
    input.model,
    input.harness?.snapshotHash,
    snapshot.projectInstructionsRevision,
  );
  const limits = planContextWindow(input.model);
  const saved = latestSummary(store, conversation.turns, scopeHash);
  const summary = saved?.summary;
  const ledger: ConversationLedger = saved
    ? ConversationLedger.parse(saved.ledger)
    : { goal: [], pins: [], files: [] };
  const first = saved?.first ?? 0;
  const turns = conversation.turns.slice(first);
  for (const turn of turns) {
    const source = store.getRun(turn.runId);
    if (!source || source.sessionId !== input.sessionId) continue;
    if (!ledger.initialRequest) {
      const original = source.snapshot.authoredRequest ?? turn.request;
      const excerpt = Array.from(original)
        .slice(0, Math.max(1, Math.floor(limits.hardLimit * 0.1)))
        .join('');
      ledger.initialRequest = {
        runId: turn.runId,
        text: excerpt,
        truncated: excerpt.length < original.length,
      };
    }
    rememberReferences(ledger, source.snapshot.requestReferences ?? []);
    ledger.files.push(...store.getConversationFiles(turn.runId));
  }
  rememberReferences(ledger, references);
  ledger.goal = [...(goal ?? [])];
  ledger.pins = latest(ledger.pins, (pin) => pin.sha256);
  ledger.files = latest(ledger.files, (file) => file.path);
  const maxLedgerTokens = Math.floor(limits.hardLimit * 0.2);
  const requiredLedger = contextTextTokens(canonicalJson({ ...ledger, files: [] })) + 8;
  let ledgerTokens = requiredLedger;
  ledger.files = ledger.files
    .reverse()
    .filter((file) => {
      const tokens = contextTextTokens(canonicalJson(file)) + 1;
      if (ledgerTokens + tokens > maxLedgerTokens) return false;
      ledgerTokens += tokens;
      return true;
    })
    .reverse();
  const repositoryTokens = references.reduce(
    (sum, ref) =>
      sum +
      (ref.kind === 'text_attachment'
        ? contextTextTokens(ref.text)
        : ref.kind === 'file' || ref.kind === 'folder'
          ? contextTextTokens(ref.path)
          : 0),
    0,
  );
  const requestTokens = input.inputs.reduce((n, item) => n + contextTextTokens(item.text), 0);
  const budget = planContextWindow(input.model, {
    fixed: contextTextTokens(input.agent.prompt) + Math.max(0, requestTokens - repositoryTokens),
    ledger: ledgerTokens,
    repository: repositoryTokens,
  });
  const historyUnavailable =
    missingSource ||
    (!summary && conversation.omittedTurns > 0) ||
    turns.some((turn) => turn.answerOmitted);
  const requiredTooLarge = requiredLedger > maxLedgerTokens || !budget.fits;
  input.conversation = {
    turns,
    omittedTurns: conversation.omittedTurns + first,
    window: {
      scopeHash,
      hardLimit: budget.hardLimit,
      requestHeadroom: budget.requestHeadroom,
      repositoryTokens,
      ledger: requiredTooLarge || historyUnavailable ? { goal: [], pins: [], files: [] } : ledger,
      ...(historyUnavailable ? { historyUnavailable: true } : {}),
      ...(requiredTooLarge ? { requiredTooLarge: true } : {}),
      ...(origin?.compact && historyTokens(turns, summary) >= RETURN_COMPACTION.historyTokens
        ? { compact: true }
        : {}),
      ...(summary ? { summary } : {}),
    },
  };
}

export function saveWindowSummary(
  store: RunStore,
  input: AgentStartInput,
  summary: ConversationSummary,
  phase: string,
  automatic: boolean,
) {
  const window = input.conversation?.window;
  if (
    !window ||
    phase !== 'completed' ||
    !automatic ||
    !input.conversation?.turns.some((turn) => turn.runId === summary.throughRunId)
  )
    throw new Error('unowned conversation summary boundary');
  store.putConversationSummary(input.runId, window.scopeHash, { summary, ledger: window.ledger });
}

export function captureConversationFiles(store: RunStore, run: StoredRun) {
  if (!run.sessionId || run.snapshot.meeting) return;
  const files: FileRef[] = [];
  for (const tool of Object.values(run.projection.toolCalls)) {
    if (
      tool.phase !== 'finished' ||
      !tool.resultRef ||
      ![
        'read',
        'write',
        'edit',
        'read_file',
        'write_file',
        'edit_file',
        'move_file',
        'delete_file',
        'read_hashline',
        'edit_hashline',
      ].includes(tool.name)
    )
      continue;
    const text = store.getArtifactText(run.runId, tool.resultRef);
    if (!text) continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      continue;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const result = value as Record<string, unknown>;
    for (const candidate of [result.path, result.from, result.to]) {
      const path = ResourcePath.safeParse(candidate);
      if (!path.success || (tool.name === 'read' && path.data.startsWith('skills/'))) continue;
      files.push({
        path: path.data,
        ...(typeof result.sha256 === 'string' && /^[0-9a-f]{64}$/.test(result.sha256)
          ? { revision: result.sha256 }
          : {}),
        ...(typeof result.tag === 'string' && /^[0-9A-F]{4}$/.test(result.tag)
          ? { anchors: [result.tag] }
          : {}),
        ...(typeof result.startLine === 'number' &&
        typeof result.endLine === 'number' &&
        Number.isSafeInteger(result.startLine) &&
        result.startLine > 0 &&
        Number.isSafeInteger(result.endLine) &&
        result.endLine >= result.startLine
          ? { lines: { start: result.startLine, end: result.endLine } }
          : {}),
      });
    }
  }
  if (files.length)
    store.putConversationFiles(
      run.runId,
      latest(files, (file) => file.path),
    );
}

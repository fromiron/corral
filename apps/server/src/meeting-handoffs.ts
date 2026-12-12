import { createHash } from 'node:crypto';
import {
  type AutoRoute,
  type Clock,
  type CorralDefinition,
  type CriteriaMatrixBlock,
  canonicalJson,
  currentAutoModelChoice,
  Identifier,
  legacyRoutedChoice,
  type MeetingCriteriaSource,
  type MeetingDecisionContent,
  type MeetingHandoffOrigin,
  type MeetingHandoffReceipt,
  MeetingHandoffRequest,
  MeetingHandoffStartRequest,
  type MeetingRoundRequest,
  type Receipt,
  type RunStatus,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import {
  activeMeetingDecision,
  compilePlanOptions,
  type MeetingResult,
  meetingDecisionCriteria,
  planCriteriaLimit,
  planSessionCreate,
  planSessionEntry,
  type SessionResult,
} from '@corral/core';
import type { Db, SqliteCorralRepository } from '@corral/storage-sqlite';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';

export interface MeetingHandoffStart {
  meetingHandoff?: MeetingHandoffOrigin;
  breakpoints?: string[];
  commandId: string;
  sessionId: string;
  brief: string;
  criteria: string[];
  mode: 'mock' | 'live';
  permissionMode?: MeetingHandoffRequest['permissionMode'];
  execution: MeetingHandoffRequest['execution'];
  definition?: CorralDefinition;
  definitionRevision: number | null;
}
type StartResult = { runId: string | null; receipt: Receipt; autoRoute?: AutoRoute | null };
export interface MeetingHandoffDeps {
  registeredScenarioIds?(projectId: string): string[];
  clock: Clock;
  start(input: MeetingHandoffStart): Promise<StartResult>;
  previous(commandId: string): StartResult | null;
  activeRun(sessionId: string): boolean;
  cancelStart(commandId: string, sessionId: string): Promise<void>;
  runResult(
    runId: string,
  ): { status: RunStatus; artifactVersionId: string | null; text: string | null } | null;
  discuss(sessionId: string, request: MeetingRoundRequest): Promise<MeetingResult>;
}
type Stored = {
  receipt: MeetingHandoffReceipt;
  start: MeetingHandoffStart;
  hash: string;
  launch?: MeetingHandoffStartRequest;
  cancelRequested?: boolean;
};

function readHandoff(json: string): Stored {
  const stored: Stored = JSON.parse(json);
  for (const { execution } of [stored.start, stored.receipt]) {
    if (execution.kind === 'auto') execution.choice = currentAutoModelChoice(execution.choice);
  }
  return stored;
}

export function meetingCriteriaSource(
  db: Db,
  target: string,
  origin: MeetingHandoffOrigin | undefined,
  rows: CriteriaMatrixBlock['rows'],
): MeetingCriteriaSource | undefined {
  if (!origin || !rows.some((row) => row.meetingItemId)) return;
  const stored = db
    .prepare<[string, string, string], { payload: string; title: string | null }>(`
     SELECT h.payload_json AS payload,s.title FROM meeting_handoffs h
       LEFT JOIN work_sessions s ON s.id=h.source_session_id
       WHERE h.source_session_id=? AND h.command_id=? AND h.target_session_id=?`)
    .get(origin.sourceSessionId, origin.commandId, target);
  if (!stored) return;
  const { receipt, start } = readHandoff(stored.payload);
  if (
    receipt.decisionVersionId !== origin.decisionVersionId ||
    receipt.sourceSessionId !== origin.sourceSessionId ||
    receipt.commandId !== origin.commandId ||
    receipt.targetSessionId !== target
  )
    return;
  const items = rows.flatMap(({ meetingItemId, text }) => {
    if (!meetingItemId) return [];
    const position = receipt.criteriaItemMap?.find(
      (item) => item.itemId === meetingItemId,
    )?.position;
    const original = position ? start.criteria[position - 1] : undefined;
    if (original === undefined) return [];
    return [{ itemId: meetingItemId, ...(original !== text ? { original } : {}) }];
  });
  if (!items.length) return;
  return {
    sessionId: origin.sourceSessionId,
    title: (receipt.sourceTitle ?? stored.title ?? '').slice(0, 200),
    deleted: receipt.sourceDeleted === true || stored.title === null,
    items,
  };
}
const ULTRA_REMOVED = 'Ultra was removed; send the handoff again with auto or a Corral.';

export class MeetingHandoffError extends Error {
  readonly status: number;
  readonly conflict?: Extract<ReturnType<typeof compilePlanOptions>, { ok: false }>;
  constructor(
    message: string,
    status = 400,
    conflict?: Extract<ReturnType<typeof compilePlanOptions>, { ok: false }>,
  ) {
    super(message);
    this.conflict = conflict;
    this.status = status;
  }
}

function sessionOrThrow(result: SessionResult) {
  if (!result.ok)
    throw new MeetingHandoffError(result.message, result.error === 'not_found' ? 404 : 409);
  return result.session;
}

/** The adopted scope is the entire handoff; prior chat is intentionally not input to the worker. */
function decisionBrief(content: MeetingDecisionContent): string {
  const sections: [string, string[]][] = [
    ['Scope', content.scope],
    ['Excluded scope', content.excludedScope],
    ['Acceptance criteria', content.acceptanceCriteria],
    ['Remaining dissent', content.remainingDissent],
    ['Risks', content.risks],
    ['Selected evidence', content.evidence],
    ['Next actions', content.actions],
    ['Rejected background (not instructions)', content.rejectedAlternatives],
  ];
  return [
    `Goal\n${content.goal}`,
    ...sections.map(
      ([title, items]) =>
        `${title}\n${items.map((item) => `- ${item}`).join('\n') || '(none recorded)'}`,
    ),
  ].join('\n\n');
}

export class MeetingHandoffService {
  private readonly pending = new Map<string, Promise<MeetingHandoffReceipt>>();
  private readonly db: Db;
  private readonly repository: SqliteCorralRepository;
  private readonly deps: MeetingHandoffDeps;
  constructor(db: Db, repository: SqliteCorralRepository, deps: MeetingHandoffDeps) {
    this.db = db;
    this.repository = repository;
    this.deps = deps;
  }

  send(sourceSessionId: string, input: MeetingHandoffRequest): Promise<MeetingHandoffReceipt> {
    const parsed = MeetingHandoffRequest.safeParse(input);
    if (!parsed.success) return Promise.reject(new MeetingHandoffError('Invalid handoff fields.'));
    const request = parsed.data;
    const key = `${sourceSessionId}:${request.commandId}`;
    const digest = (value: unknown) =>
      createHash('sha256')
        .update(canonicalJson({ sourceSessionId, request: value }))
        .digest('hex');
    const hashes: [string, ...string[]] = [digest(request)];
    if (request.execution.kind === 'auto') {
      const choice = legacyRoutedChoice(request.execution.choice);
      if (choice) hashes.push(digest({ ...request, execution: { ...request.execution, choice } }));
    }
    const ongoing = this.pending.get(key);
    if (ongoing)
      return ongoing.then((receipt) => {
        if (!hashes.includes(this.stored(sourceSessionId, request.commandId)?.hash ?? ''))
          throw new MeetingHandoffError('This handoff command already has different content.', 409);
        return receipt;
      });
    const work = this.sendOnce(sourceSessionId, request, hashes);
    this.pending.set(key, work);
    const clear = () => {
      if (this.pending.get(key) === work) this.pending.delete(key);
    };
    void work.then(clear, clear);
    return work;
  }

  private async sendOnce(
    sourceSessionId: string,
    request: MeetingHandoffRequest,
    hashes: [string, ...string[]],
  ) {
    let stored = this.stored(sourceSessionId, request.commandId);
    if (stored && !hashes.includes(stored.hash))
      throw new MeetingHandoffError('This handoff command already has different content.', 409);
    if (!stored) stored = await this.prepare(sourceSessionId, request, hashes);
    stored = this.reconcile(stored);
    if (stored.cancelRequested && stored.receipt.state !== 'cancelled')
      return this.cancel(sourceSessionId, request.commandId);
    if (!['starting', 'uncertain'].includes(stored.receipt.state)) return this.view(stored);
    return this.dispatch(stored);
  }

  startDraft(
    sourceSessionId: string,
    commandId: string,
    input: MeetingHandoffStartRequest,
  ): Promise<MeetingHandoffReceipt> {
    const parsed = MeetingHandoffStartRequest.safeParse(input);
    if (!parsed.success)
      return Promise.reject(new MeetingHandoffError('Invalid draft start request.'));
    const key = `${sourceSessionId}:${commandId}`;
    const ongoing = this.pending.get(key);
    if (ongoing)
      return ongoing.then(() => this.startDraft(sourceSessionId, commandId, parsed.data));
    let stored = this.stored(sourceSessionId, commandId);
    if (!stored) return Promise.reject(new MeetingHandoffError('The handoff does not exist.', 404));
    stored = this.reconcile(stored);
    if (stored.cancelRequested && stored.receipt.state !== 'cancelled')
      return this.cancel(sourceSessionId, commandId);
    if (
      stored.launch &&
      stored.launch.commandId === parsed.data.commandId &&
      stored.launch.targetHasDraft !== parsed.data.targetHasDraft
    )
      return Promise.reject(
        new MeetingHandoffError('This draft start command has different content.', 409),
      );
    if (!['drafted', 'starting', 'uncertain'].includes(stored.receipt.state))
      return Promise.resolve(this.view(stored));
    if (parsed.data.targetHasDraft) return Promise.resolve(this.view(stored));
    const source = this.repository.session(sourceSessionId);
    if (
      !source?.meeting ||
      !activeMeetingDecision(source.meeting, stored.receipt.decisionVersionId)
    )
      return Promise.reject(
        new MeetingHandoffError('Only a current, adopted decision version can be started.'),
      );
    stored.launch = parsed.data;
    stored.receipt.state = 'starting';
    stored.receipt.detail = null;
    this.save(stored);
    const work = this.dispatch(stored);
    this.pending.set(key, work);
    const clear = () => {
      if (this.pending.get(key) === work) this.pending.delete(key);
    };
    void work.then(clear, clear);
    return work;
  }

  private async dispatch(stored: Stored): Promise<MeetingHandoffReceipt> {
    const { sourceSessionId, commandId, entryId } = stored.receipt;
    // a handoff saved with the removed Ultra is refused, not started as plain auto.
    const { execution } = stored.start;
    if ('qualityPreset' in execution || 'ultra' in execution) {
      stored.receipt.state = 'refused';
      stored.receipt.detail = ULTRA_REMOVED;
      this.save(stored);
      throw new MeetingHandoffError(ULTRA_REMOVED);
    }
    if (execution.kind === 'auto') {
      const limit = planCriteriaLimit(stored.start.criteria);
      if (limit) {
        stored.receipt.state = 'refused';
        stored.receipt.detail = limit.code;
        this.save(stored);
        throw new MeetingHandoffError(limit.code, 400, limit);
      }
    }
    const source = this.repository.session(sourceSessionId);
    if (
      !source?.meeting ||
      !activeMeetingDecision(source.meeting, stored.receipt.decisionVersionId)
    )
      throw new MeetingHandoffError('Only a current, adopted decision version can be started.');
    // Recheck after recovery or asynchronous configuration lookup; never enter an active target.
    const target = this.repository.session(stored.receipt.targetSessionId);
    if (
      !target ||
      target.archivedAt ||
      target.meeting ||
      !this.db
        .prepare('SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL')
        .get(target.projectId) ||
      this.deps.activeRun(target.sessionId) ||
      target.entries.some(
        (entry) => entry.entryId !== entryId && ['queued', 'undelivered'].includes(entry.state),
      )
    ) {
      stored.receipt.state = 'drafted';
      stored.receipt.detail =
        'The target is unavailable or has other pending work; saved as a draft.';
      this.save(stored);
      return this.view(stored);
    }
    let result: StartResult | null;
    try {
      result =
        this.deps.previous(stored.start.commandId) ??
        (await this.deps.start({
          ...stored.start,
          meetingHandoff: stored.start.meetingHandoff ?? {
            sourceSessionId,
            commandId,
            decisionVersionId: stored.receipt.decisionVersionId,
          },
        }));
    } catch {
      result = this.deps.previous(stored.start.commandId);
    }
    stored = this.stored(sourceSessionId, commandId) ?? stored;
    if (result) this.settle(stored, result);
    else if (!stored.cancelRequested) {
      stored.receipt.state = 'uncertain';
      stored.receipt.detail =
        'The start response is unknown. Check this receipt before retrying the same command.';
      this.save(stored);
    }
    if (stored.cancelRequested) {
      try {
        return await this.cancel(sourceSessionId, commandId);
      } catch {
        return this.view(this.stored(sourceSessionId, commandId) ?? stored);
      }
    }
    return this.view(stored);
  }

  private async prepare(
    sourceSessionId: string,
    request: MeetingHandoffRequest,
    hashes: [string, ...string[]],
  ): Promise<Stored> {
    const corral =
      request.execution.kind === 'corral'
        ? await this.repository.get(request.execution.corralId)
        : null;
    return this.db
      .transaction(() => {
        const existing = this.stored(sourceSessionId, request.commandId);
        if (existing) {
          if (!hashes.includes(existing.hash))
            throw new MeetingHandoffError(
              'This handoff command already has different content.',
              409,
            );
          return existing;
        }
        const source = this.repository.session(sourceSessionId);
        const decision =
          source?.meeting && activeMeetingDecision(source.meeting, request.decisionVersionId);
        if (!source?.meeting)
          throw new MeetingHandoffError('The source meeting does not exist.', 404);
        if (!decision)
          throw new MeetingHandoffError(
            'Only a current, adopted decision version can be handed off.',
          );
        if (
          !this.db
            .prepare(
              'SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL',
            )
            .get(source.projectId)
        )
          throw new MeetingHandoffError('The project is archived.', 409);
        if (
          request.execution.kind === 'corral' &&
          (!corral || corral.projectId !== source.projectId)
        )
          throw new MeetingHandoffError('Choose a Corral from this project.');
        const options = request.planOptions;
        if (options && (options.savedCorral?.corralId ?? null) !== (corral?.corralId ?? null))
          throw new MeetingHandoffError('The plan must pin the selected saved Corral.');
        const revision = options?.savedCorral?.revision ?? corral?.definitionRevision;
        const definition = corral
          ? this.repository.getDefinition(corral.corralId, revision!)
          : null;
        if (corral && !definition)
          throw new MeetingHandoffError('The selected Corral is not runnable.');
        const now = this.deps.clock.nowIso();
        const key = createHash('sha256')
          .update(`${sourceSessionId}:${request.commandId}`)
          .digest('hex')
          .slice(0, 32);
        const target =
          request.target.kind === 'existing'
            ? this.repository.session(request.target.sessionId)
            : sessionOrThrow(
                planSessionCreate(
                  { projectId: source.projectId, title: request.target.title },
                  { now, sessionId: `session_handoff_${key}` },
                ),
              );
        if (!target || target.meeting || target.archivedAt || target.projectId !== source.projectId)
          throw new MeetingHandoffError(
            'The target must be an unarchived work session in this project.',
          );
        const sourceCriteria = meetingDecisionCriteria(decision);
        const compiled =
          options &&
          compilePlanOptions({
            options,
            criteria: sourceCriteria,
            corralId: `plan_${key}`,
            name: 'Meeting plan',
            brief: decision.content.goal,
            ...(definition && revision ? { savedDefinition: { revision, definition } } : {}),
            registeredScenarioIds: this.deps.registeredScenarioIds?.(source.projectId) ?? [],
          });
        if (compiled && !compiled.ok) throw new MeetingHandoffError(compiled.code, 400, compiled);
        const selected = compiled?.selectedCriteria ?? sourceCriteria;
        const criteria = selected.map((c) => c.text);
        if (!compiled && request.execution.kind === 'auto') {
          const limit = planCriteriaLimit(criteria);
          if (limit) throw new MeetingHandoffError(limit.code, 400, limit);
        }
        const brief = decisionBrief({ ...decision.content, acceptanceCriteria: criteria });
        const board = source.meeting.board;
        const criteriaItemMap = selected.flatMap(({ itemId }, index) => {
          const meta = decision.itemMetadata?.find((m) => m.itemId === itemId);
          if (!meta && !compiled) return [];
          const cardId = meta?.boardCardId;
          const alternatives = cardId
            ? board?.alternativeGroups
                .filter((g) => g.cardIds.includes(cardId))
                .flatMap((g) => g.cardIds)
            : [];
          const dissentCardIds = board?.cards
            .filter(
              (c) =>
                c.kind === 'dissent' && (c.cardId === cardId || alternatives?.includes(c.cardId)),
            )
            .map((c) => c.cardId);
          return [
            {
              position: index + 1,
              itemId,
              ...(cardId ? { cardId } : {}),
              ...(meta?.sourceRefs ? { sourceRefs: meta.sourceRefs } : {}),
              ...(dissentCardIds?.length ? { dissentCardIds } : {}),
            },
          ];
        });
        const lineage = {
          ...(criteriaItemMap.length ? { criteriaItemMap } : {}),
          ...(compiled ? { leftOutCriteria: compiled.leftOutCriteria } : {}),
        };
        const meetingHandoff = {
          sourceSessionId,
          commandId: request.commandId,
          decisionVersionId: request.decisionVersionId,
          ...lineage,
        };
        if (brief.length > 20_000)
          throw new MeetingHandoffError('The adopted decision is too long for a work request.');
        const active = this.deps.activeRun(target.sessionId);
        const pending = target.entries.some((entry) =>
          ['queued', 'undelivered'].includes(entry.state),
        );
        const draft = request.action === 'draft' || request.targetHasDraft || active || pending;
        const startCommandId = `meeting_start_${key}`;
        const entryId = `entry_handoff_${key}`;
        const permissions = request.permissionMode
          ? { permissionMode: request.permissionMode }
          : {};
        const saved = planSessionEntry(
          target,
          target.sessionId,
          {
            ...permissions,
            intent: 'next',
            text: brief,
            state: 'undelivered',
            commandId: startCommandId,
            meetingHandoff,
          },
          { now, entryId },
        );
        sessionOrThrow(this.repository.saveSession(saved));
        const receipt: MeetingHandoffReceipt = {
          ...lineage,
          ...(options ? { planOptions: options } : {}),
          commandId: request.commandId,
          ...permissions,
          startCommandId,
          sourceSessionId,
          decisionVersionId: request.decisionVersionId,
          targetSessionId: target.sessionId,
          entryId,
          action: request.action,
          execution: request.execution,
          definitionRevision: revision ?? null,
          mode: request.mode,
          brief,
          state: draft ? 'drafted' : 'starting',
          runId: null,
          createdAt: now,
          result: null,
          detail: request.targetHasDraft
            ? 'The target has an unsent draft.'
            : active
              ? 'The target has an active run.'
              : pending
                ? 'The target has pending requests.'
                : null,
        };
        const stored: Stored = {
          receipt,
          hash: hashes[0],
          start: {
            ...permissions,
            commandId: startCommandId,
            sessionId: target.sessionId,
            brief,
            criteria,
            meetingHandoff,
            ...(compiled ? { breakpoints: compiled.breakpoints } : {}),
            mode: request.mode,
            execution: request.execution,
            definitionRevision: receipt.definitionRevision,
            ...(compiled
              ? { definition: compiled.draft.definition }
              : definition
                ? { definition }
                : {}),
          },
        };
        this.db
          .prepare('INSERT INTO meeting_handoffs VALUES (?,?,?,?,?)')
          .run(
            sourceSessionId,
            request.commandId,
            target.sessionId,
            stored.hash,
            JSON.stringify(stored),
          );
        return stored;
      })
      .immediate();
  }

  receipt(sourceSessionId: string, commandId: string): MeetingHandoffReceipt | null {
    const stored = this.stored(sourceSessionId, commandId);
    return stored ? this.view(this.reconcile(stored)) : null;
  }

  list(sessionId: string): MeetingHandoffReceipt[] {
    const rows = this.db
      .prepare(
        'SELECT payload_json FROM meeting_handoffs WHERE source_session_id=? OR target_session_id=? ORDER BY rowid DESC',
      )
      .all(sessionId, sessionId) as { payload_json: string }[];
    return rows.map((row) => this.view(this.reconcile(readHandoff(row.payload_json))));
  }

  async cancel(sourceSessionId: string, commandId: string) {
    let stored = this.stored(sourceSessionId, commandId);
    if (!stored) throw new MeetingHandoffError('The handoff does not exist.', 404);
    stored = this.reconcile(stored);
    const state = stored.receipt.state;
    stored.cancelRequested = true;
    stored.receipt.state = 'uncertain';
    stored.receipt.detail = 'Cancellation was requested; the runtime has not confirmed it yet.';
    this.save(stored);
    try {
      if (state !== 'drafted')
        await this.deps.cancelStart(stored.start.commandId, stored.start.sessionId);
    } catch {
      throw new MeetingHandoffError(
        'Cancellation could not be confirmed. Retry cancellation using this handoff receipt.',
        503,
      );
    }
    stored = this.stored(sourceSessionId, commandId) ?? stored;
    stored.receipt.state = 'cancelled';
    stored.receipt.detail = 'The person cancelled this handoff.';
    this.save(stored);
    this.updateEntry(stored);
    return this.view(stored);
  }

  async rediscuss(
    sourceSessionId: string,
    commandId: string,
    request: { commandId: string; mode: 'mock' | 'live' },
  ): Promise<MeetingResult> {
    const receipt = this.receipt(sourceSessionId, commandId);
    const result = receipt?.runId ? this.deps.runResult(receipt.runId) : null;
    if (!receipt?.runId || !result || !TERMINAL_RUN_STATUSES.has(result.status))
      throw new MeetingHandoffError('Wait for a terminal work result before discussing it.', 409);
    const text = `Discuss this work result.\nDecision: ${receipt.decisionVersionId}\nSession: ${receipt.targetSessionId}\nRun: ${receipt.runId}\nStatus: ${result.status}\nArtifact: ${result.artifactVersionId ?? '(none)'}\n\n${result.text ?? '(No final artifact was produced.)'}`;
    if (text.length > 20_000)
      throw new MeetingHandoffError('This result is too long for a meeting message.');
    return this.deps.discuss(sourceSessionId, { kind: 'message', ...request, text });
  }

  private stored(sourceSessionId: string, commandId: string): Stored | null {
    const row = this.db
      .prepare(
        'SELECT payload_json FROM meeting_handoffs WHERE source_session_id=? AND command_id=?',
      )
      .get(sourceSessionId, commandId) as { payload_json: string } | undefined;
    return row ? readHandoff(row.payload_json) : null;
  }

  private save(stored: Stored) {
    this.db
      .prepare(
        'UPDATE meeting_handoffs SET payload_json=? WHERE source_session_id=? AND command_id=?',
      )
      .run(JSON.stringify(stored), stored.receipt.sourceSessionId, stored.receipt.commandId);
  }

  private reconcile(stored: Stored): Stored {
    if (['starting', 'uncertain', 'cancelled'].includes(stored.receipt.state)) {
      const known = this.deps.previous(stored.start.commandId);
      if (known) this.settle(stored, known);
    }
    return stored;
  }

  private settle(stored: Stored, result: StartResult) {
    this.db
      .transaction(() => {
        stored.receipt.runId = result.runId;
        if (result.autoRoute) stored.receipt.autoRoute = result.autoRoute;
        if (!stored.cancelRequested && stored.receipt.state !== 'cancelled') {
          stored.receipt.state =
            result.receipt.status === 'cancelled'
              ? 'cancelled'
              : result.runId
                ? 'started'
                : result.receipt.error?.code === 'RUN_ALREADY_ACTIVE'
                  ? 'drafted'
                  : 'refused';
          stored.receipt.detail = result.receipt.error?.message ?? null;
        }
        this.save(stored);
        this.updateEntry(stored);
      })
      .immediate();
  }

  private updateEntry(stored: Stored) {
    const receipt = stored.receipt;
    const result = this.repository.updateSessionEntryNow(receipt.targetSessionId, receipt.entryId, {
      state:
        receipt.state === 'cancelled'
          ? 'dismissed'
          : receipt.state === 'started'
            ? 'started'
            : receipt.state === 'refused'
              ? 'refused'
              : 'undelivered',
      runId: receipt.runId,
      detail: receipt.detail,
    });
    if (
      !result.ok &&
      result.error === 'not_found' &&
      !this.repository.session(receipt.targetSessionId)
    )
      return;
    sessionOrThrow(result);
  }

  private view(stored: Stored): MeetingHandoffReceipt {
    const result = stored.receipt.runId ? this.deps.runResult(stored.receipt.runId) : null;
    const source =
      stored.receipt.sourceTitle === undefined
        ? this.repository.session(stored.receipt.sourceSessionId)?.title
        : undefined;
    return {
      ...stored.receipt,
      ...(source ? { sourceTitle: source.slice(0, 200) } : {}),
      criteria: stored.start.criteria,
      result: result
        ? { status: result.status, artifactVersionId: result.artifactVersionId }
        : null,
    };
  }
}

export function registerMeetingHandoffRoutes(app: FastifyInstance, service: MeetingHandoffService) {
  const fail = (error: unknown, reply: FastifyReply) => {
    if (error instanceof MeetingHandoffError)
      return reply
        .code(error.status)
        .send({ error: { message: error.message, ...error.conflict } });
    throw error;
  };
  app.post<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs',
    async (request, reply) => {
      try {
        return {
          handoff: await service.send(
            request.params.sessionId,
            request.body as MeetingHandoffRequest,
          ),
        };
      } catch (error) {
        return fail(error, reply);
      }
    },
  );
  app.get<{ Params: { sessionId: string } }>(
    '/api/v1/sessions/:sessionId/meeting-handoffs',
    async (request) => ({ handoffs: service.list(request.params.sessionId) }),
  );
  app.get<{ Params: { sessionId: string; commandId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs/:commandId',
    async (request, reply) => {
      const handoff = service.receipt(request.params.sessionId, request.params.commandId);
      return handoff
        ? { handoff }
        : reply.code(404).send({ error: { message: 'The handoff does not exist.' } });
    },
  );
  app.post<{ Params: { sessionId: string; commandId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs/:commandId/cancel',
    async (request, reply) => {
      try {
        return {
          handoff: await service.cancel(request.params.sessionId, request.params.commandId),
        };
      } catch (error) {
        return fail(error, reply);
      }
    },
  );
  app.post<{ Params: { sessionId: string; commandId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs/:commandId/start',
    async (request, reply) => {
      try {
        return {
          handoff: await service.startDraft(
            request.params.sessionId,
            request.params.commandId,
            request.body as MeetingHandoffStartRequest,
          ),
        };
      } catch (error) {
        return fail(error, reply);
      }
    },
  );
  app.post<{ Params: { sessionId: string; commandId: string } }>(
    '/api/v1/sessions/:sessionId/meeting/handoffs/:commandId/rediscuss',
    async (request, reply) => {
      const body = z
        .strictObject({ commandId: Identifier, mode: z.enum(['mock', 'live']) })
        .safeParse(request.body);
      if (!body.success)
        return reply.code(400).send({ error: { message: 'Invalid discussion request.' } });
      try {
        return await service.rediscuss(
          request.params.sessionId,
          request.params.commandId,
          body.data,
        );
      } catch (error) {
        return fail(error, reply);
      }
    },
  );
}

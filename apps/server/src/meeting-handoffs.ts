import { createHash } from 'node:crypto';
import {
  type Clock,
  type CriteriaMatrixBlock,
  canonicalJson,
  type MeetingCriteriaSource,
  type MeetingHandoffOrigin,
  type MeetingHandoffReceipt,
  MeetingHandoffRequest,
  MeetingHandoffStartRequest,
  MeetingRediscussRequest,
  type MeetingRoundRequest,
  type Receipt,
  TERMINAL_WORK_PHASES,
  type WorkRequest,
} from '@corral/contracts';
import {
  activeMeetingDecision,
  decisionBrief,
  handoffSpeakers,
  type MeetingResult,
  meetingDecisionCriteria,
  planCriteriaLimit,
  planSessionCreate,
  planSessionEntry,
  type SessionResult,
  selectMeetingCriteria,
} from '@corral/core';
import type { Db, SqliteCorralRepository } from '@corral/storage-sqlite';
import type { FastifyInstance, FastifyReply } from 'fastify';

export interface MeetingHandoffStart {
  meetingHandoff: MeetingHandoffOrigin;
  commandId: string;
  sessionId: string;
  brief: string;
  criteria: string[];
  mode: 'mock' | 'live';
  permissionMode?: MeetingHandoffRequest['permissionMode'];
  execution: MeetingHandoffRequest['execution'];
}
type StartResult = { runId: string | null; receipt: Receipt; requestId?: string };
type ResultConditions = Pick<
  WorkRequest,
  'round' | 'reason' | 'checks' | 'judgements' | 'reviews' | 'approval' | 'options'
>;
function conditionSummary(runId: string, work: ResultConditions) {
  const checks = work.checks?.filter((check) => check.runId === runId) ?? [];
  const names = new Set([
    ...(work.options.checkIds ?? []),
    ...checks.map((check) => check.commandId),
  ]);
  const review = work.reviews?.findLast((item) => item.target.runId === runId);
  const goal = work.judgements?.findLast((item) => item.runId === runId);
  return [
    'Rounds: ' + work.round,
    ...[...names].map((id) => {
      const check = checks.findLast((c) => c.commandId === id);
      return (
        'Required check ' +
        id +
        ': ' +
        (check?.verdict ?? 'not run') +
        (check?.reason ? ' (' + check.reason + ')' : '')
      );
    }),
    ...(review || work.options.reviewer
      ? [
          'Independent review: ' +
            (review?.submission?.verdict ?? review?.reason ?? review?.status ?? 'not run'),
        ]
      : []),
    ...(goal ? ['Goal: ' + goal.verdict] : []),
    ...(work.approval || work.options.userApproval
      ? ['Adoption: ' + (work.approval?.decision ?? 'not decided')]
      : []),
    ...(work.reason ? ['Reason: ' + work.reason] : []),
  ].join('\n');
}
export interface MeetingHandoffDeps {
  registeredScenarioIds?(projectId: string): string[];
  clock: Clock;
  start(input: MeetingHandoffStart): Promise<StartResult>;
  previous(commandId: string): StartResult | null;
  activeRun(sessionId: string): boolean;
  cancelStart(commandId: string, sessionId: string): Promise<void>;
  runResult(runId: string):
    | (NonNullable<MeetingHandoffReceipt['result']> & {
        text: string | null;
        conditions: ResultConditions;
      })
    | null;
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
  return JSON.parse(json);
}

export function meetingCriteriaSource(
  db: Db,
  origin: MeetingHandoffOrigin | undefined,
  rows: CriteriaMatrixBlock['rows'],
): MeetingCriteriaSource | undefined {
  if (!origin || !rows.some((row) => row.meetingItemId)) return;
  const target = origin.targetSessionId;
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

const HELD = {
  draft_open: 'The target has an unsent draft.',
  active_run: 'The target has an active run.',
  pending_requests: 'The target has pending requests.',
};

function explain(
  { receipt }: Stored,
  detail: string | null,
  reason?: MeetingHandoffReceipt['reason'],
) {
  receipt.detail = detail;
  if (reason) receipt.reason = reason;
  else delete receipt.reason;
}

export class MeetingHandoffError extends Error {
  readonly status: number;
  readonly conflict?: Extract<ReturnType<typeof selectMeetingCriteria>, { ok: false }>;
  constructor(
    message: string,
    status = 400,
    conflict?: Extract<ReturnType<typeof selectMeetingCriteria>, { ok: false }>,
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
    const hash = createHash('sha256')
      .update(canonicalJson({ sourceSessionId, request }))
      .digest('hex');
    const ongoing = this.pending.get(key);
    if (ongoing)
      return ongoing.then((receipt) => {
        if (hash !== this.stored(sourceSessionId, request.commandId)?.hash)
          throw new MeetingHandoffError('This handoff command already has different content.', 409);
        return receipt;
      });
    const work = this.sendOnce(sourceSessionId, request, hash);
    this.pending.set(key, work);
    const clear = () => {
      if (this.pending.get(key) === work) this.pending.delete(key);
    };
    void work.then(clear, clear);
    return work;
  }

  private async sendOnce(sourceSessionId: string, request: MeetingHandoffRequest, hash: string) {
    let stored = this.stored(sourceSessionId, request.commandId);
    if (stored && hash !== stored.hash)
      throw new MeetingHandoffError('This handoff command already has different content.', 409);
    if (!stored) stored = await this.prepare(sourceSessionId, request, hash);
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
    explain(stored, null);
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
    const limit = planCriteriaLimit(stored.start.criteria);
    if (limit) {
      stored.receipt.state = 'refused';
      explain(stored, limit.code, 'criteria_limit');
      this.save(stored);
      throw new MeetingHandoffError(limit.code, 400, limit);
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
      explain(
        stored,
        'The target is unavailable or has other pending work; saved as a draft.',
        'target_busy',
      );
      this.save(stored);
      return this.view(stored);
    }
    let result: StartResult | null;
    try {
      result = this.deps.previous(stored.start.commandId) ?? (await this.deps.start(stored.start));
    } catch {
      result = this.deps.previous(stored.start.commandId);
    }
    stored = this.stored(sourceSessionId, commandId) ?? stored;
    if (result) this.settle(stored, result);
    else if (!stored.cancelRequested) {
      stored.receipt.state = 'uncertain';
      explain(
        stored,
        'The start response is unknown. Check this receipt before retrying the same command.',
        'unconfirmed',
      );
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
    hash: string,
  ): Promise<Stored> {
    return this.db
      .transaction(() => {
        const existing = this.stored(sourceSessionId, request.commandId);
        if (existing) {
          if (hash !== existing.hash)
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
        const options = request.planOptions;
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
        const selection =
          options &&
          selectMeetingCriteria({
            options,
            criteria: sourceCriteria,
            registeredScenarioIds: this.deps.registeredScenarioIds?.(source.projectId) ?? [],
          });
        if (selection && !selection.ok)
          throw new MeetingHandoffError(selection.code, 400, selection);
        const selected = selection?.selectedCriteria ?? sourceCriteria;
        const criteria = selected.map((c) => c.text);
        if (!selection) {
          const limit = planCriteriaLimit(criteria);
          if (limit) throw new MeetingHandoffError(limit.code, 400, limit);
        }
        const brief = decisionBrief({ ...decision.content, acceptanceCriteria: criteria });
        const board = source.meeting.board;
        const criteriaItemMap = selected.flatMap(({ itemId }, index) => {
          const meta = decision.itemMetadata?.find((m) => m.itemId === itemId);
          if (!meta && !selection) return [];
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
          ...(selection ? { leftOutCriteria: selection.leftOutCriteria } : {}),
        };
        const meetingHandoff = {
          sourceSessionId,
          targetSessionId: target.sessionId,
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
        const held = request.targetHasDraft
          ? 'draft_open'
          : active
            ? 'active_run'
            : pending
              ? 'pending_requests'
              : null;
        const draft = request.action === 'draft' || held;
        const startCommandId = `meeting_start_${key}`;
        const entryId = `entry_handoff_${key}`;
        const permissions = request.permissionMode
          ? { permissionMode: request.permissionMode }
          : {};
        const { advisor: _advisor, ...execution } = request.execution;
        const saved = planSessionEntry(
          target,
          target.sessionId,
          {
            ...permissions,
            intent: 'next',
            text: brief,
            state: 'undelivered',
            start: { mode: request.mode, ...execution, ...permissions },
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
          mode: request.mode,
          brief,
          state: draft ? 'drafted' : 'starting',
          runId: null,
          createdAt: now,
          result: null,
          detail: held ? HELD[held] : null,
          ...(held ? { reason: held } : {}),
        };
        const stored: Stored = {
          receipt,
          hash,
          start: {
            ...permissions,
            commandId: startCommandId,
            sessionId: target.sessionId,
            brief,
            criteria,
            meetingHandoff,
            mode: request.mode,
            execution: request.execution,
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
    const current = stored.receipt.runId && this.deps.runResult(stored.receipt.runId);
    if (
      state === 'refused' ||
      (current && TERMINAL_WORK_PHASES.has(current.phase)) ||
      (!stored.cancelRequested && state === 'cancelled')
    )
      return this.view(stored);
    stored.cancelRequested = true;
    stored.receipt.state = 'uncertain';
    explain(
      stored,
      'Cancellation was requested; the runtime has not confirmed it yet.',
      'cancelling',
    );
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
    const known = this.deps.previous(stored.start.commandId);
    if (known && known.runId !== stored.receipt.runId) this.settle(stored, known);
    this.confirmCancellation(stored);
    return this.view(stored);
  }

  private confirmCancellation(stored: Stored) {
    const { runId } = stored.receipt;
    const result = runId ? this.deps.runResult(runId) : null;
    if (runId && (!result || !TERMINAL_WORK_PHASES.has(result.phase))) return;
    const cancelled = !runId || result?.phase === 'cancelled';
    if (runId) delete stored.cancelRequested;
    stored.receipt.state = cancelled ? 'cancelled' : 'started';
    if (cancelled) explain(stored, 'The person cancelled this handoff.', 'cancelled');
    else explain(stored, null);
    this.db
      .transaction(() => {
        this.save(stored);
        this.updateEntry(stored);
      })
      .immediate();
  }

  async rediscuss(
    sourceSessionId: string,
    commandId: string,
    { ask, ...request }: MeetingRediscussRequest,
  ): Promise<MeetingResult> {
    const receipt = this.receipt(sourceSessionId, commandId);
    const result = receipt?.runId ? this.deps.runResult(receipt.runId) : null;
    if (!receipt?.runId || !result || !TERMINAL_WORK_PHASES.has(result.phase))
      throw new MeetingHandoffError('Wait for a terminal work result before discussing it.', 409);
    const meeting = ask && this.repository.session(sourceSessionId)?.meeting;
    const speaker =
      meeting &&
      handoffSpeakers(receipt, meeting).find((item) => item.participantId === ask.participantId);
    if (ask && !speaker)
      throw new MeetingHandoffError('This participant raised nothing this handoff rests on.');
    const lead =
      ask && speaker
        ? `${ask.question}\n\n${[...new Set([...speaker.raised, ...speaker.objected])].map((line) => `- ${line}`).join('\n')}\n\n`
        : '';
    const text = `${lead}Discuss this work result.\nDecision: ${receipt.decisionVersionId}\nSession: ${receipt.targetSessionId}\nRun: ${result.runId}\nStatus: ${result.status}\nRequest: ${result.phase}\n${conditionSummary(result.runId, result.conditions)}\nArtifact: ${result.artifactVersionId ?? '(none)'}\n\n${result.text ?? '(No final artifact was produced.)'}`;
    if (text.length > 20_000)
      throw new MeetingHandoffError('This result is too long for a meeting message.');
    return this.deps.discuss(sourceSessionId, {
      kind: 'message',
      ...request,
      text,
      ...(ask ? { mentions: [ask.participantId] } : {}),
    });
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
      if (known && (!stored.cancelRequested || known.runId !== stored.receipt.runId))
        this.settle(stored, known);
    }
    if (stored.cancelRequested && stored.receipt.runId) this.confirmCancellation(stored);
    return stored;
  }

  private settle(stored: Stored, result: StartResult) {
    this.db
      .transaction(() => {
        stored.receipt.runId = result.runId;
        if (result.requestId) stored.receipt.requestId = result.requestId;
        if (!stored.cancelRequested && stored.receipt.state !== 'cancelled') {
          stored.receipt.state =
            result.receipt.status === 'cancelled'
              ? 'cancelled'
              : result.runId
                ? 'started'
                : result.receipt.error?.code === 'RUN_ALREADY_ACTIVE'
                  ? 'drafted'
                  : 'refused';
          const refused = result.receipt.error;
          explain(stored, refused?.message ?? null, refused?.code);
        }
        if (stored.cancelRequested && result.runId) stored.receipt.state = 'uncertain';
        this.save(stored);
        if (!stored.cancelRequested) this.updateEntry(stored);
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
    const titleOf = (kept: string | undefined, sessionId: string) =>
      (kept ?? this.repository.session(sessionId)?.title)?.slice(0, 200) || undefined;
    const sourceTitle = titleOf(stored.receipt.sourceTitle, stored.receipt.sourceSessionId);
    const targetTitle = titleOf(stored.receipt.targetTitle, stored.receipt.targetSessionId);
    return {
      ...stored.receipt,
      ...(sourceTitle ? { sourceTitle } : {}),
      ...(targetTitle ? { targetTitle } : {}),
      criteria: stored.start.criteria,
      result: result
        ? {
            runId: result.runId,
            phase: result.phase,
            status: result.status,
            artifactVersionId: result.artifactVersionId,
          }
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
      const body = MeetingRediscussRequest.safeParse(request.body);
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

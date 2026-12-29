import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import {
  AcceptAssistantProposal,
  ASSISTANT_PROJECT_ID,
  type AssistantProfile,
  AssistantProposal,
  type AssistantProposalView,
  type CommandError,
  Identifier,
  MEETING_BOT_FACES,
  MeetingConfig,
  type MeetingJudge,
  type MeetingView,
  type ModelChoice,
  type ProposeRequest,
  ProposeResult,
  type RunStatus,
  SECRETARY_ID,
  type WorkRow,
  WorkState,
} from '@corral/contracts';
import {
  type MeetingBots,
  type MeetingService,
  meetingLanes,
  type RunProjection,
  type RunSnapshot,
  type SessionEntryState,
  type WorkSession,
} from '@corral/core';
import type { Db, SqliteCorralRepository } from '@corral/storage-sqlite';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { botNames } from './assistant.ts';
import type { Outcome, OutsideWork } from './outside-work.ts';

const Accepted = z.strictObject({
  key: z.string(),
  operationId: Identifier,
  mode: z.enum(['mock', 'live']),
  proposal: AssistantProposal,
  targetId: Identifier.nullable(),
  done: z.boolean(),
});
type Accepted = z.infer<typeof Accepted>;

type Conversation = Extract<AssistantProposalView['target'], { kind: 'conversation' }>;

class ProposalRefusal extends Error {
  readonly code: CommandError['code'];
  constructor(code: CommandError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

const REFUSAL_STATUS: Partial<Record<CommandError['code'], number>> = {
  SCHEMA_INVALID: 400,
  TARGET_NOT_FOUND: 404,
  CAPABILITY_DENIED: 403,
  STORAGE_UNAVAILABLE: 503,
};

interface ProposalDeps {
  path: string;
  db: Db;
  sessions: SqliteCorralRepository;
  bots: MeetingBots;
  meetings: Pick<MeetingService, 'send' | 'view'>;
  profile(): AssistantProfile | null;
  canJudge(judge: MeetingJudge): Promise<boolean>;
  lastChoice(projectId: string, mode: 'mock' | 'live'): ModelChoice | null;
  run(runId: string): { projection: RunProjection; mode: 'mock' | 'live' } | null;
  artifact(runId: string, ref: string): string | null;
  lastSaid(runId: string): string | null;
  row(projectId: string, sessionId: string): WorkRow | undefined;
  startWork(
    work: Extract<OutsideWork, { projectId: string }>,
    options: Extract<AssistantProposal, { kind: 'work' }>,
    mode: 'mock' | 'live',
  ): Promise<Outcome>;
}

const SAID_MAX = 2000;
const UNSTARTED: Partial<Record<SessionEntryState, WorkState>> = {
  refused: 'attention',
  undelivered: 'attention',
  dismissed: 'cancelled',
};
const ENDED = new Set<WorkRow['state']>(['succeeded', 'failed', 'interrupted', 'cancelled']);

export class AssistantProposals {
  private readonly deps: ProposalDeps;
  private readonly finishing = new Map<string, Promise<void>>();
  constructor(deps: ProposalDeps) {
    this.deps = deps;
  }

  propose(request: ProposeRequest, asker: RunSnapshot): ProposeResult | { problem: string } {
    const { modelProfile, reasoning, externalAgentId: agentId, externalAgentConfig } = asker.main;
    const choice: ModelChoice = {
      modelProfile,
      ...(reasoning ? { reasoning } : {}),
      ...(agentId
        ? {
            externalAgent: {
              agentId,
              ...(externalAgentConfig ? { config: externalAgentConfig } : {}),
            },
          }
        : {}),
    };
    const draft = this.filled(request, choice, asker.mode);
    if ('problem' in draft) return draft;
    const proposed = AssistantProposal.safeParse(draft);
    return proposed.success
      ? { proposed: proposed.data, next: 'shown_as_a_card_the_person_may_press' }
      : { problem: proposed.error.issues[0]?.message ?? 'invalid proposal' };
  }

  private filled(
    { bot, meeting, work }: ProposeRequest,
    choice: ModelChoice,
    mode: 'mock' | 'live',
  ): AssistantProposal | { problem: string } {
    const profile = this.deps.profile();
    const { bots } = this.deps.bots.list();
    const worn = new Set([profile?.face, ...bots.map(({ face }) => face)]);
    const free = MEETING_BOT_FACES.filter((one) => !worn.has(one));
    if (bot) {
      const { instructions: prompt, ...named } = bot;
      return { kind: 'bot', draft: { ...named, prompt, face: free[0] ?? 'rabbit' } };
    }
    const { projectId } = (meeting ?? work)!;
    if (!this.open(projectId))
      return { problem: 'there is no such project; read the status again' };
    if (work)
      return {
        kind: 'work',
        ...work,
        choice: this.deps.lastChoice(projectId, mode) ?? choice,
        workingCopy: this.isGit(projectId),
      };
    const { participants, ...asked } = meeting!;
    const missing = participants.find(
      ({ botId }) => botId && !bots.some((saved) => saved.botId === botId),
    );
    if (missing) return { problem: `no saved bot has the ID ${missing.botId}` };
    const config = MeetingConfig.safeParse({
      version: 1,
      participants: participants.map(({ botId, name, role, instructions }, index) => {
        const participantId = `p${index + 1}`;
        const saved = bots.find((one) => one.botId === botId);
        if (!saved)
          return {
            participantId,
            name,
            face: free.shift() ?? MEETING_BOT_FACES[index],
            prompt: instructions,
            ...(role ? { role } : {}),
            ...choice,
          };
        const { description: _d, revision: _r, updatedAt: _u, model, ...person } = saved;
        return { participantId, ...person, ...(role ? { role } : {}), ...(model ?? choice) };
      }),
      secretary: {
        ...(profile?.model ?? choice),
        ...(profile ? { name: profile.name } : {}),
      },
    });
    return config.success
      ? { kind: 'meeting', ...asked, meeting: config.data }
      : { problem: config.error.issues[0]?.message ?? 'invalid participants' };
  }

  private open(projectId: string) {
    return (
      projectId !== ASSISTANT_PROJECT_ID &&
      Boolean(
        this.deps.db
          .prepare(
            'SELECT 1 FROM projects WHERE id=? AND archived_at IS NULL AND deleted_at IS NULL',
          )
          .get(projectId),
      )
    );
  }

  private isGit(projectId: string) {
    return (
      this.deps.db
        .prepare('SELECT is_git FROM workspace_bindings WHERE project_id=?')
        .pluck()
        .get(projectId) === 1
    );
  }

  private read(): Accepted[] {
    if (!existsSync(this.deps.path)) return [];
    try {
      return z.array(Accepted).parse(JSON.parse(readFileSync(this.deps.path, 'utf8')));
    } catch {
      throw new ProposalRefusal('STORAGE_UNAVAILABLE', 'Accepted proposals cannot be read.');
    }
  }

  private write(key: string, record: Accepted | null) {
    const kept = this.read().filter((one) => one.key !== key);
    const temporary = `${this.deps.path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, JSON.stringify(record ? [...kept, record] : kept), { mode: 0o600 });
    renameSync(temporary, this.deps.path);
  }

  private offered(runId: string, callId: string) {
    const run = this.deps.run(runId);
    const call = run?.projection.toolCalls[callId];
    const text =
      call?.name === 'propose' && call.phase === 'finished' && call.resultRef
        ? this.deps.artifact(runId, call.resultRef)
        : null;
    const saved = text ? ProposeResult.safeParse(JSON.parse(text)) : null;
    if (!run || !saved?.success)
      throw new ProposalRefusal('TARGET_NOT_FOUND', 'There is no such proposal.');
    return { proposal: saved.data.proposed, mode: run.mode };
  }

  async view(runId: string, callId: string): Promise<AssistantProposalView> {
    const { proposal } = this.offered(runId, callId);
    const record = this.read().find((one) => one.key === `${runId}/${callId}`);
    if (!record) return { proposal, state: 'open', target: null };
    return {
      proposal: record.proposal,
      state: record.done ? 'done' : 'unfinished',
      target: await this.target(record),
    };
  }

  private async target({
    proposal,
    operationId,
    targetId,
    done,
  }: Accepted): Promise<AssistantProposalView['target']> {
    if (!targetId) return done ? { kind: 'gone' } : null;
    if (proposal.kind === 'bot') {
      const bot = this.deps.bots.list().bots.find(({ botId }) => botId === targetId);
      return bot
        ? { kind: 'bot', botId: bot.botId, name: bot.name, face: bot.face }
        : { kind: 'gone' };
    }
    const session = this.deps.sessions.session(targetId);
    if (!session) return { kind: 'gone' };
    const row = this.deps.row(proposal.projectId, targetId);
    const { status, runId } =
      proposal.kind === 'work'
        ? this.workOf(session, operationId, row)
        : { status: row?.state ?? null, runId: row?.runId ?? null };
    const meeting = proposal.kind === 'meeting' ? await this.deps.meetings.view(targetId) : null;
    return {
      kind: 'conversation',
      sessionId: targetId,
      title: session.title,
      status,
      runId,
      answers: meeting ? answersIn(meeting) : 0,
      decisions: meeting ? meetingLanes(meeting).decided : 0,
      said:
        proposal.kind === 'work' && runId && status && ENDED.has(status)
          ? (this.deps.lastSaid(runId)?.slice(0, SAID_MAX) ?? null)
          : null,
    };
  }

  private workOf(
    { entries }: Pick<WorkSession, 'entries'>,
    operationId: string,
    row: WorkRow | undefined,
  ): Pick<Conversation, 'status' | 'runId'> {
    const entry = entries.find(({ commandId }) => commandId === operationId);
    if (!entry?.runId) return { status: (entry && UNSTARTED[entry.state]) ?? null, runId: null };
    const { runId, state } = this.deps.db
      .prepare<[string], { runId: string; state: RunStatus }>(
        `SELECT now.id AS runId, now.status AS state FROM runs first
          LEFT JOIN work_requests w ON w.request_id=first.request_id
          JOIN runs now ON now.id=coalesce(w.current_run_id,first.id) WHERE first.id=?`,
      )
      .get(entry.runId)!;
    if (row?.runId === runId) return { status: row.state, runId };
    const ended = WorkState.safeParse(state);
    return { status: ended.success ? ended.data : 'running', runId };
  }

  async accept(
    runId: string,
    callId: string,
    proposal: AssistantProposal,
  ): Promise<AssistantProposalView> {
    const key = `${runId}/${callId}`;
    const offered = this.offered(runId, callId);
    if (offered.proposal.kind !== proposal.kind)
      throw new ProposalRefusal('SCHEMA_INVALID', 'The proposal is of another kind.');
    if (!this.read().some((one) => one.key === key)) {
      this.refuseUnmakeable(proposal);
      this.write(key, {
        key,
        operationId: `proposal_${randomUUID().replaceAll('-', '')}`,
        mode: offered.mode,
        proposal,
        targetId: null,
        done: false,
      });
    }
    await this.finish(key);
    return this.view(runId, callId);
  }

  private refuseUnmakeable(proposal: AssistantProposal) {
    if (proposal.kind !== 'bot') {
      if (!this.open(proposal.projectId))
        throw new ProposalRefusal('TARGET_NOT_FOUND', 'The project is no longer open.');
      return;
    }
    const taken = new Set(this.deps.bots.list().bots.flatMap(botNames));
    const assistant = this.deps.profile()?.name;
    if (assistant) taken.add(assistant.toLowerCase());
    if (botNames(proposal.draft).some((name) => taken.has(name)))
      throw new ProposalRefusal('REVISION_CONFLICT', 'Another bot already has this name.');
  }

  private finish(key: string): Promise<void> {
    const ongoing = this.finishing.get(key);
    if (ongoing) return ongoing;
    const work = this.carryOut(key).finally(() => this.finishing.delete(key));
    this.finishing.set(key, work);
    return work;
  }

  private async carryOut(key: string) {
    const record = this.read().find((one) => one.key === key);
    if (!record || record.done) return;
    const { proposal, operationId, mode } = record;
    if (proposal.kind === 'bot') {
      this.write(key, { ...record, targetId: operationId });
      if (!this.deps.bots.list().bots.some(({ botId }) => botId === operationId))
        this.deps.bots.saveBot(operationId, { expectedRevision: 0, draft: proposal.draft });
      return this.write(key, { ...record, targetId: operationId, done: true });
    }
    if (record.targetId && !this.deps.sessions.session(record.targetId))
      return this.write(key, { ...record, done: true });
    if (proposal.kind === 'work') {
      const { projectId, request } = proposal;
      const client = this.deps.profile()?.name ?? 'Corral';
      const started = await this.deps.startWork(
        { commandId: operationId, client, text: request, projectId },
        proposal,
        mode,
      );
      if (!started.ok) {
        if (
          started.error.code !== 'REQUEST_OUTCOME_UNKNOWN' &&
          started.error.code !== 'STORAGE_UNAVAILABLE'
        )
          this.write(key, null);
        throw new ProposalRefusal(started.error.code, started.error.message);
      }
      return this.write(key, { ...record, targetId: started.sessionId, done: true });
    }
    const { projectId, title, meeting, question } = proposal;
    if (!record.targetId && meeting.judge && !(await this.deps.canJudge(meeting.judge))) {
      this.write(key, null);
      throw new ProposalRefusal('SCHEMA_INVALID', 'Choose a connected meeting judge.');
    }
    const made = await this.deps.sessions.createSession({ operationId, projectId, title, meeting });
    if (!made.ok) {
      this.write(key, null);
      throw new ProposalRefusal('REVISION_CONFLICT', made.message);
    }
    const { sessionId } = made.session;
    this.write(key, { ...record, targetId: sessionId });
    const asked = await this.deps.meetings.send(
      sessionId,
      {
        kind: 'message',
        commandId: operationId,
        mode,
        text: question,
        mentions: meeting.participants.map(({ participantId }) => participantId),
      },
      { quotedText: true },
    );
    if (!asked.ok) throw new ProposalRefusal('REVISION_CONFLICT', asked.message);
    this.write(key, { ...record, targetId: sessionId, done: true });
  }

  async resume() {
    for (const { key, done } of this.read())
      if (!done)
        await this.finish(key).catch((error: unknown) =>
          console.warn(`assistant proposal: ${error instanceof Error ? error.name : 'unknown'}`),
        );
  }
}

const answersIn = ({ rounds }: MeetingView) =>
  rounds
    .flatMap(({ answers }) => answers)
    .filter(({ participantId, status }) => participantId !== SECRETARY_ID && status === 'answered')
    .length;

export function registerAssistantProposalRoutes(app: FastifyInstance, cards: AssistantProposals) {
  app.register(async (routes) => {
    routes.setErrorHandler((error, _request, reply) => {
      if (!(error instanceof ProposalRefusal)) throw error;
      return reply
        .code(REFUSAL_STATUS[error.code] ?? 409)
        .send({ error: { code: error.code, message: error.message } });
    });
    const path = '/api/v1/assistant/proposals/:runId/:callId';
    type Card = { Params: { runId: string; callId: string } };
    routes.get<Card>(path, async ({ params }, reply) =>
      reply
        .header('Cache-Control', 'private, no-store')
        .send(await cards.view(params.runId, params.callId)),
    );
    routes.post<Card>(path, async ({ params, body }) => {
      const request = AcceptAssistantProposal.safeParse(body);
      if (!request.success) throw new ProposalRefusal('SCHEMA_INVALID', 'Invalid proposal.');
      return cards.accept(params.runId, params.callId, request.data.proposal);
    });
  });
}

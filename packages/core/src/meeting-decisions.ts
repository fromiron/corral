import {
  type Clock,
  canonicalJson,
  DecisionField,
  MeetingAdoptDecisionRequest,
  type MeetingAnswerReference,
  type MeetingDecisionItemMeta,
  type MeetingDecisionVersion,
  type MeetingDecisionWithdrawal,
  type MeetingMinutes,
  MeetingMinutesDocument,
  type MeetingState,
  MeetingWithdrawDecisionRequest,
  SECRETARY_ID,
} from '@corral/contracts';
import { boardWithMinutes, meetingCommandHash } from './meeting-board.ts';
import type { CorralRepository, SessionResult } from './repository/index.ts';
import type { RuntimeTransport } from './transport.ts';

type Repository = Pick<CorralRepository, 'getSession' | 'updateSession'>;
type Failure = {
  ok: false;
  error: 'not_found' | 'invalid' | 'conflict' | 'storage_unavailable';
  message: string;
};
export type MeetingDecisionResult<T> = ({ ok: true } & T) | Failure;
export interface MeetingDecisionsServiceDeps {
  repository: Repository;
  clock: Clock;
  newDecisionId(): string;
  transport?: Pick<RuntimeTransport, 'getSnapshot'>;
}

export const SECRETARY_MINUTES_INSTRUCTIONS = `Return only one JSON object (no prose or Markdown fences), with exactly these fields:
{"issues":[{"title":"short label","text":"issue"}],"claims":[{"roundId":"source round ID","participantId":"speaker ID","title":"short label","text":"claim"}],"agreements":[{"title":"short label","text":"agreement","supporters":[{"roundId":"source round ID","participantId":"speaker ID"}]}],"remainingDissent":[{"roundId":"source round ID","participantId":"speaker ID","title":"short label","text":"remaining disagreement"}],"unverifiedFacts":[{"title":"short label","text":"fact to check"}],"decisionPoints":[{"title":"the open choice as a short question","options":[{"title":"short label","text":"what choosing this means","sources":[{"roundId":"source round ID","participantId":"speaker ID"}]}]}],"candidates":[{"candidateId":"candidate_1","content":{"goal":"goal","scope":["scope"],"excludedScope":["excluded scope"],"acceptanceCriteria":["completion criterion"],"remainingDissent":["remaining disagreement"],"evidence":["selected evidence"],"risks":["risk"],"actions":["proposed action"],"rejectedAlternatives":["rejected background"]}}]}
Use the actual roundId and participantId references supplied with the messages. Claims, agreements, remaining dissent and decision point options may only cite participants whose answers succeeded; silence or failure is never agreement. A title is at most eight words and its text one or two sentences; write each point once. A decision point is a choice still open between two to six alternatives that participants actually raised; leave decisionPoints empty when there is none. Preserve all unresolved disagreements in remainingDissent and relevant decision candidates. Keep uncertain statements in unverifiedFacts. Use empty arrays when nothing is supported, including candidates when the conversation has not reached a proposed conclusion. For a requested development plan, actions describe implementation steps supported by the discussion; an everyday conversation does not need software architecture or verification sections. Candidates and actions are proposals, never adopted decisions or instructions to execute. Do not invent sources, evidence or agreements.`;

const failure = (error: Failure['error'], message: string): Failure => ({
  ok: false,
  error,
  message,
});
function saveFailure(saved: Exclude<SessionResult, { ok: true }>): Failure {
  return failure(saved.error === 'revision_conflict' ? 'conflict' : saved.error, saved.message);
}

/** Candidates never qualify: only a human-adopted version still in force can be handed off. */
export function activeMeetingDecision(
  meeting: Pick<MeetingState, 'decisions' | 'decisionWithdrawals'>,
  versionId: string,
): MeetingDecisionVersion | null {
  if (meeting.decisionWithdrawals?.some((item) => item.versionId === versionId)) return null;
  if (meeting.decisions?.some((item) => item.supersedesVersionId === versionId)) return null;
  return meeting.decisions?.find((item) => item.versionId === versionId) ?? null;
}

/** Projects completed secretary output into a saved document. Reading/recovery never calls a model. */
export async function recordMeetingMinutes(
  deps: { repository: Repository; transport: RuntimeTransport; clock: Clock },
  sessionId: string,
  roundId: string,
): Promise<MeetingDecisionResult<{ minutes: MeetingMinutes }>> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const session = await deps.repository.getSession(sessionId);
    if (!session?.meeting) return failure('not_found', 'The meeting does not exist.');
    const meeting = session.meeting;
    const existing = meeting.minutes?.find((item) => item.roundId === roundId);
    if (existing) return { ok: true, minutes: existing };
    const index = meeting.rounds.findIndex((item) => item.roundId === roundId);
    const round = meeting.rounds[index];
    const answer = round?.answers.find((item) => item.participantId === SECRETARY_ID);
    if (
      round?.kind !== 'secretary' ||
      round.stoppedAt ||
      answer?.state !== 'started' ||
      !answer.runId
    )
      return failure('invalid', 'Only a completed secretary answer can become meeting minutes.');
    const runId = answer.runId;
    let text: string;
    try {
      const { projection } = await deps.transport.getSnapshot(runId);
      if (projection.status !== 'succeeded')
        return failure('invalid', 'The secretary has not completed its answer.');
      const parts = await Promise.all(
        (projection.output?.artifactVersionIds ?? []).map((id) =>
          deps.transport.getArtifactText(runId, id),
        ),
      );
      text = parts.filter((part): part is string => part !== null).join('\n\n');
    } catch {
      return failure(
        'storage_unavailable',
        'The secretary answer is unavailable. Try again when its record can be read.',
      );
    }
    let document: MeetingMinutesDocument | null = null;
    let error: string | null = null;
    try {
      const parsed = MeetingMinutesDocument.safeParse(
        JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/u, '$1')),
      );
      if (parsed.success) document = parsed.data;
      else
        error =
          'The secretary did not return valid structured meeting minutes. Ask the secretary to summarise again.';
    } catch {
      error =
        'The secretary did not return valid JSON meeting minutes. Ask the secretary to summarise again.';
    }
    if (document) {
      const references: MeetingAnswerReference[] = [
        ...document.claims,
        ...document.remainingDissent,
        ...document.agreements.flatMap((item) => item.supporters),
        ...(document.decisionPoints ?? []).flatMap((point) =>
          point.options.flatMap((option) => option.sources),
        ),
      ];
      const checked = new Set<string>();
      for (const reference of references) {
        const key = `${reference.roundId}/${reference.participantId}`;
        if (checked.has(key)) continue;
        checked.add(key);
        const source = meeting.rounds
          .slice(0, index)
          .find((item) => item.roundId === reference.roundId);
        const sourceAnswer = source?.answers.find(
          (item) => item.participantId === reference.participantId,
        );
        let answered = false;
        if (
          reference.participantId !== SECRETARY_ID &&
          sourceAnswer?.state === 'started' &&
          sourceAnswer.runId
        ) {
          try {
            const { projection } = await deps.transport.getSnapshot(sourceAnswer.runId);
            answered = projection.status === 'succeeded';
          } catch {
            return failure(
              'storage_unavailable',
              'A cited answer is unavailable. Try again when its record can be read.',
            );
          }
        }
        if (!answered) {
          document = null;
          error =
            'The secretary attributed a statement to a participant who did not answer successfully in that source round. Ask for corrected minutes.';
          break;
        }
      }
    }
    const minutes: MeetingMinutes = {
      minutesId: roundId,
      roundId,
      createdAt: deps.clock.nowIso(),
      document,
      error,
    };
    const saved = await deps.repository.updateSession(sessionId, {
      expectedRevision: session.revision,
      meeting: {
        ...meeting,
        ...(document ? { board: boardWithMinutes(meeting, minutes) } : {}),
        minutes: [...(meeting.minutes ?? []), minutes],
      },
    });
    if (saved.ok) return { ok: true, minutes };
    if (saved.error !== 'revision_conflict') return saveFailure(saved);
  }
  return failure(
    'conflict',
    'The meeting changed while its minutes were being recorded. Try again.',
  );
}

export function meetingDecisionCriteria(decision: MeetingDecisionVersion) {
  return decision.content.acceptanceCriteria.map((text, index) => {
    const meta = decision.itemMetadata?.find(
      (m) => m.field === 'acceptanceCriteria' && m.index === index,
    );
    return {
      text,
      itemId:
        meta?.itemId ??
        `item_${meetingCommandHash([decision.versionId, 'acceptanceCriteria', index])}`,
    };
  });
}

function decisionItems(
  meeting: MeetingState,
  request: MeetingAdoptDecisionRequest,
  versionId: string,
) {
  const previous = meeting.decisions?.find((d) => d.versionId === request.supersedesVersionId);
  const prior = previous?.itemMetadata ?? [];
  const claims = request.itemMetadata ?? [];
  const byId = new Set(claims.map((m) => m.itemId));
  if (
    byId.size !== claims.length ||
    new Set(claims.map((m) => `${m.field}:${m.index}`)).size !== claims.length
  )
    return null;
  for (const m of claims) {
    const old = prior.find((i) => i.itemId === m.itemId);
    const disposition = meeting.board?.cardDispositions.find((d) => d.itemId === m.itemId);
    if (
      !old &&
      (!disposition ||
        (disposition.disposition === 'adopted' ? disposition.field : 'rejectedAlternatives') !==
          m.field)
    )
      return null;
    if (
      m.index >= request.content[m.field].length ||
      (m.boardCardId && m.boardCardId !== (old?.boardCardId ?? disposition?.cardId))
    )
      return null;
  }
  const items: MeetingDecisionItemMeta[] = [];
  for (const field of DecisionField.options) {
    for (const [index, text] of request.content[field].entries()) {
      const claim = claims.find((m) => m.field === field && m.index === index);
      const old = claim
        ? prior.find((m) => m.itemId === claim.itemId)
        : (prior.find(
            (m) =>
              !byId.has(m.itemId) &&
              m.field === field &&
              previous?.content[field][m.index] === text,
          ) ??
          prior.find(
            (m) =>
              !byId.has(m.itemId) &&
              m.field === field &&
              m.index === index &&
              previous?.content[field].length === request.content[field].length &&
              !request.content[field].includes(previous.content[field][m.index]!),
          ));
      const disposition =
        claim && meeting.board?.cardDispositions.find((d) => d.itemId === claim.itemId);
      const boardCardId = old?.boardCardId ?? disposition?.cardId;
      const card = meeting.board?.cards.find((c) => c.cardId === boardCardId);
      const itemId =
        claim?.itemId ?? old?.itemId ?? `item_${meetingCommandHash([versionId, field, index])}`;
      const sourceRefs = claim?.sourceRefs ?? old?.sourceRefs ?? card?.sourceRefs;
      items.push({
        itemId,
        field,
        index,
        ...(sourceRefs ? { sourceRefs } : {}),
        ...(boardCardId ? { boardCardId } : {}),
      });
      byId.add(itemId);
    }
  }
  return items;
}

export class MeetingDecisionsService {
  private readonly deps: MeetingDecisionsServiceDeps;

  constructor(deps: MeetingDecisionsServiceDeps) {
    this.deps = deps;
  }

  async adopt(
    sessionId: string,
    input: MeetingAdoptDecisionRequest,
  ): Promise<MeetingDecisionResult<{ decision: MeetingDecisionVersion }>> {
    const parsed = MeetingAdoptDecisionRequest.safeParse(input);
    if (!parsed.success) return failure('invalid', 'The decision request is not valid.');
    const request = parsed.data;
    for (let attempt = 0; attempt < 5; attempt++) {
      const session = await this.deps.repository.getSession(sessionId);
      if (!session?.meeting) return failure('not_found', 'The meeting does not exist.');
      const meeting = session.meeting;
      const previous = meeting.decisions?.find((item) => item.commandId === request.commandId);
      if (previous) {
        if (previous.adoptionHash || request.itemMetadata)
          return previous.adoptionHash === meetingCommandHash(request)
            ? { ok: true, decision: previous }
            : failure('conflict', 'This command already adopted a different decision.');
        const identity = {
          minutesId: previous.minutesId,
          candidateId: previous.candidateId,
          content: previous.content,
          supersedesVersionId: previous.supersedesVersionId,
        };
        return canonicalJson(identity) ===
          canonicalJson({
            minutesId: request.minutesId,
            candidateId: request.candidateId,
            content: request.content,
            supersedesVersionId: request.supersedesVersionId ?? null,
          })
          ? { ok: true, decision: previous }
          : failure('conflict', 'This command already adopted a different decision.');
      }
      if (meeting.decisionWithdrawals?.some((item) => item.commandId === request.commandId))
        return failure('conflict', 'This command already withdrew a decision.');
      const source = meeting.minutes?.find((item) => item.minutesId === request.minutesId);
      if (!source?.document?.candidates.some((item) => item.candidateId === request.candidateId))
        return failure(
          'invalid',
          'Choose a candidate from valid meeting minutes before adopting it.',
        );
      if (
        request.supersedesVersionId &&
        !activeMeetingDecision(meeting, request.supersedesVersionId)
      )
        return failure('conflict', 'Only a decision still in force can be replaced.');
      const versionId = this.deps.newDecisionId();
      const itemMetadata = decisionItems(meeting, request, versionId);
      if (!itemMetadata) return failure('invalid', 'Invalid decision item identity or position.');
      const checked = new Set<string>();
      for (const ref of (request.itemMetadata ?? []).flatMap((m) => m.sourceRefs ?? [])) {
        const answer = meeting.rounds
          .find((r) => r.roundId === ref.roundId)
          ?.answers.find((a) => a.participantId === ref.participantId);
        if (
          ref.participantId === SECRETARY_ID ||
          answer?.state !== 'started' ||
          !answer.runId ||
          !this.deps.transport
        )
          return failure('invalid', 'Invalid source answer.');
        if (checked.has(answer.runId)) continue;
        try {
          if (
            (await this.deps.transport.getSnapshot(answer.runId)).projection.status !== 'succeeded'
          )
            return failure('invalid', 'The cited answer did not succeed.');
        } catch {
          return failure('storage_unavailable', 'The cited answer is unavailable.');
        }
        checked.add(answer.runId);
      }
      const decision: MeetingDecisionVersion = {
        ...request,
        versionId,
        itemMetadata,
        adoptionHash: meetingCommandHash(request),
        supersedesVersionId: request.supersedesVersionId ?? null,
        createdAt: this.deps.clock.nowIso(),
      };
      const saved = await this.deps.repository.updateSession(sessionId, {
        expectedRevision: session.revision,
        meeting: { ...meeting, decisions: [...(meeting.decisions ?? []), decision] },
      });
      if (saved.ok) return { ok: true, decision };
      if (saved.error !== 'revision_conflict') return saveFailure(saved);
    }
    return failure(
      'conflict',
      'The meeting changed while the decision was being adopted. Try again.',
    );
  }

  async withdraw(
    sessionId: string,
    input: MeetingWithdrawDecisionRequest,
  ): Promise<MeetingDecisionResult<{ withdrawal: MeetingDecisionWithdrawal }>> {
    const parsed = MeetingWithdrawDecisionRequest.safeParse(input);
    if (!parsed.success) return failure('invalid', 'The withdrawal request is not valid.');
    const request = parsed.data;
    for (let attempt = 0; attempt < 5; attempt++) {
      const session = await this.deps.repository.getSession(sessionId);
      if (!session?.meeting) return failure('not_found', 'The meeting does not exist.');
      const meeting = session.meeting;
      const previous = meeting.decisionWithdrawals?.find(
        (item) => item.commandId === request.commandId,
      );
      if (previous)
        return previous.versionId === request.versionId && previous.reason === request.reason
          ? { ok: true, withdrawal: previous }
          : failure('conflict', 'This command already withdrew a different decision.');
      if (meeting.decisions?.some((item) => item.commandId === request.commandId))
        return failure('conflict', 'This command already adopted a decision.');
      if (!activeMeetingDecision(meeting, request.versionId))
        return failure('conflict', 'Only a decision still in force can be withdrawn.');
      const withdrawal: MeetingDecisionWithdrawal = {
        ...request,
        createdAt: this.deps.clock.nowIso(),
      };
      const saved = await this.deps.repository.updateSession(sessionId, {
        expectedRevision: session.revision,
        meeting: {
          ...meeting,
          decisionWithdrawals: [...(meeting.decisionWithdrawals ?? []), withdrawal],
        },
      });
      if (saved.ok) return { ok: true, withdrawal };
      if (saved.error !== 'revision_conflict') return saveFailure(saved);
    }
    return failure(
      'conflict',
      'The meeting changed while the decision was being withdrawn. Try again.',
    );
  }
}

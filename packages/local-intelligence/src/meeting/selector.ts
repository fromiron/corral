import { createHash } from 'node:crypto';
import {
  type DecisionCancellation,
  type MeetingNoteAction,
  type MeetingSelectionInput,
  type MeetingSelectorResult,
  meetingJudgeHistory,
  type Scheduler,
} from '@corral/contracts';
import type { Bundle } from '../bundle.ts';
import type { EmbedRequest } from '../engine/engine.ts';
import { coefficients, dot, embeddingSize } from './linear.ts';
import { type NoteContext, noteEncoder, rankContext } from './notes.ts';
import participant from './participant-ko.json' with { type: 'json' };

export const MEETING_PREPROCESS_VERSION = 'meeting-text-v2';
/** The share of a score that comes from name and role; the rest is the person's own turns. */
const ROLE_WEIGHT = 0.25;
/** Enough for a six-person meeting's roles and history several times over. */
const CACHED_VECTORS = 512;

const clean = (text: string) => [...text.trim()].slice(0, 1800).join('');

/** The message, then each participant's name, aliases, role and the turns they posted. */
export function meetingTexts(input: MeetingSelectionInput) {
  const { history, lastSpeaker } = meetingJudgeHistory(input);
  return {
    lastSpeaker,
    message: clean(input.message),
    participants: input.participants.map((person) => ({
      participantId: person.participantId,
      role: clean(
        [person.name, ...(person.aliases ?? []), person.role, person.prompt]
          .filter((part) => part?.trim())
          .join('\n'),
      ),
      turns: history
        .filter((turn) => turn.participantId === person.participantId)
        .map((turn) => clean(turn.text))
        .filter(Boolean),
    })),
  };
}

interface ParticipantSimilarity {
  participantId: string;
  role: number | null;
  history: number | null;
}

/**
 * Each participant's score from role and history similarity. Someone without turns has
 * `history: null` and stands on their role, or whoever spoke first would keep every turn; someone
 * without a role has `role: null` and stands on their turns. Who answers is the policy's call.
 */
export function blendedScores(scores: ParticipantSimilarity[]): MeetingSelectorResult['scores'] {
  return scores.map(({ participantId, role, history }) => ({
    participantId,
    score:
      role === null
        ? (history ?? 0)
        : history === null
          ? role
          : ROLE_WEIGHT * role + (1 - ROLE_WEIGHT) * history,
  }));
}

const recent = coefficients(participant.recent, [participant.scale], embeddingSize)[0]!;
const intent = coefficients(
  participant.intent.coefficients,
  participant.intent.scale,
  embeddingSize + 1,
);

function speakerIntent(query: Float32Array) {
  const relativeToTopic = (row: Float64Array) => row[0]! + dot(query, row, 1);
  const same = relativeToTopic(intent[0]!);
  const other = relativeToTopic(intent[1]!);
  if (same - Math.max(0, other) > participant.intent.continueMargin) return 'continue';
  if (other - Math.max(0, same) > participant.intent.otherMargin) return 'other';
  return 'topic';
}

function rankParticipants(
  scores: ParticipantSimilarity[],
  query: Float32Array,
  lastSpeaker: string,
) {
  const request = speakerIntent(query);
  if (request === 'continue') {
    return scores.map(({ participantId }) => ({
      participantId,
      score: Number(participantId === lastSpeaker),
    }));
  }
  const continuation = participant.bias + dot(query, recent);
  const logits = scores.map(({ participantId, role, history }) => {
    if (request === 'other' && participantId === lastSpeaker) return -Infinity;
    return (
      (role === null ? 0 : role * participant.role + participant.withRole) +
      (history === null ? 0 : history * participant.history + participant.withHistory) +
      (participantId === lastSpeaker ? continuation : 0)
    );
  });
  const max = Math.max(...logits);
  const weights = logits.map((logit) => Math.exp(logit - max));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return scores.map(({ participantId }, i) => ({ participantId, score: weights[i]! / total }));
}

/** The part of the embedding engine the selector uses. */
export interface MeetingEngine {
  readonly bundle?: Bundle;
  available(): true | string;
  embed(request: EmbedRequest, cancellation?: DecisionCancellation): Promise<Float32Array[]>;
}

const realTimers: Scheduler = {
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};

export class LocalMeetingSelector {
  private readonly engine: MeetingEngine;
  private readonly release: string;
  private readonly timers: Scheduler;
  /** Keyed by a hash so that no meeting text stays in memory; oldest use goes first. */
  private readonly vectors = new Map<string, Float32Array>();

  constructor(engine: MeetingEngine, release: string, timers: Scheduler = realTimers) {
    this.engine = engine;
    this.release = release;
    this.timers = timers;
  }

  private supports(encoder: string, query: Float32Array) {
    return this.engine.bundle?.models.meeting.sha256 === encoder && query.length === embeddingSize;
  }

  private async vector(text: string, cancellation: DecisionCancellation) {
    if (cancellation.aborted) throw new Error('meeting analysis cancelled');
    const key = createHash('sha256')
      .update(`classification\0${MEETING_PREPROCESS_VERSION}\0${this.release}\0${text}`)
      .digest('hex');
    const known = this.vectors.get(key);
    if (known) {
      this.vectors.delete(key);
      this.vectors.set(key, known);
      return known;
    }
    const [vector] = await this.engine.embed(
      { texts: [text], task: 'classification', overflow: 'truncate' },
      cancellation,
    );
    if (!vector || !vector.every(Number.isFinite)) throw new Error('unusable meeting embedding');
    this.vectors.set(key, vector);
    if (this.vectors.size > CACHED_VECTORS) {
      for (const oldest of this.vectors.keys()) {
        this.vectors.delete(oldest);
        break;
      }
    }
    return vector;
  }

  private async compare<T>(
    message: string,
    rank: (query: Float32Array, vector: (text: string) => Promise<Float32Array>) => Promise<T>,
    parent?: DecisionCancellation,
  ): Promise<T | null> {
    if (!message || parent?.aborted || this.engine.available() !== true) return null;
    const abort = new AbortController();
    const off = parent?.onCancel(() => abort.abort());
    const stop = this.timers.after(1500, () => abort.abort());
    const cancellation: DecisionCancellation = {
      get aborted() {
        return abort.signal.aborted;
      },
      onCancel(fn) {
        abort.signal.addEventListener('abort', fn);
        return () => abort.signal.removeEventListener('abort', fn);
      },
    };
    try {
      const query = await this.vector(message, cancellation);
      const result = await rank(query, (text) => this.vector(text, cancellation));
      return abort.signal.aborted ? null : result;
    } catch {
      return null;
    } finally {
      stop();
      off?.();
    }
  }

  rankNotes(
    message: string,
    examples: Partial<Record<MeetingNoteAction, string | string[]>>,
    cancellation: DecisionCancellation,
    context?: NoteContext,
  ) {
    return this.compare(
      clean(message),
      async (query, vector) => {
        if (context && this.supports(noteEncoder, query))
          return rankContext(message, query, vector, context);
        const scores = [];
        for (const action of Object.keys(examples) as MeetingNoteAction[]) {
          const value = examples[action];
          if (!value?.length) continue;
          const choices = typeof value === 'string' ? [value] : value;
          let score = -Infinity;
          for (const text of choices) score = Math.max(score, dot(query, await vector(text)));
          scores.push({ action, score });
        }
        return scores.sort((a, b) => b.score - a.score);
      },
      cancellation,
    );
  }

  /** Scores only; this selector reports no `needsReply`, so it never asks for silence. */
  async select(input: MeetingSelectionInput): Promise<MeetingSelectorResult | null> {
    if (input.participants.length < 2) return null;
    const { message, participants, lastSpeaker } = meetingTexts(input);
    const described = input.participants.map((person) =>
      Boolean(person.prompt.trim() || person.role?.trim()),
    );
    // Without any role only turns tell people apart, and someone yet to speak has none to compare.
    if (!described.some(Boolean) && participants.some((person) => !person.turns.length))
      return null;
    return this.compare(message, async (query, vector) => {
      const similarity = async (text: string) => dot(query, await vector(text));
      const scores = [];
      for (const [index, { participantId, role, turns }] of participants.entries()) {
        // A name or alias alone says nothing about what someone can answer.
        const roleScore = described[index] ? await similarity(role) : null;
        const turnScores = [];
        for (const turn of turns) turnScores.push(await similarity(turn));
        scores.push({
          participantId,
          role: roleScore,
          history: turnScores.length ? Math.max(...turnScores) : null,
        });
      }
      if (
        lastSpeaker &&
        this.supports(participant.encoder, query) &&
        /\p{Script=Hangul}/u.test(message)
      ) {
        return { scores: rankParticipants(scores, query, lastSpeaker) };
      }
      return { scores: blendedScores(scores) };
    });
  }
}

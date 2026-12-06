import type {
  AdvisorReviewRequest,
  AgentAdapter,
  AgentHandle,
  AgentHost,
  AgentSettlement,
  AgentStartInput,
  ParentQuestionMessage,
  RequestPermit,
  ToolOutcome,
} from '@corral/contracts';

export interface ScriptedAgentOptions {
  /** Model requests per execution. A steer accepted between requests reaches the next one. */
  turns: number;
  /** Awaited before each reply; tests pass a Gate to pin interleavings, demos pass a delay. */
  beforeReply?: (turn: number, input: AgentStartInput) => Promise<void>;
  /**
   * Reply text. The default echoes inputs and delivered directives so steering is observable.
   * `notes` are what collaboration produced so far (answers, versions read) on the last turn.
   */
  reply?: (
    turn: number,
    input: AgentStartInput,
    permit: RequestPermit,
    notes: readonly string[],
  ) => string;
  /** Append the collaboration notes after the reply as raw lines. Default on; demos write them. */
  appendNotes?: boolean;
  /**
   * Takes over one execution when it returns a settlement (tests that need a specific move);
   * returning null leaves the default behaviour.
   */
  script?: (input: AgentStartInput, host: AgentHost) => Promise<AgentSettlement | null>;
  /** Use the protocol tools a role and its links allow (spawn/await, ask, reply). Default on. */
  collaborate?: boolean;
  simulated?: boolean;
  /**
   * What a reviewer submits: a verdict (written as a valid review of the draft it was given),
   * or raw text. Default: revise in round 1, pass after (demos and tests only).
   */
  review?: (input: AgentStartInput) => 'pass' | 'revise' | 'inconclusive' | string;
  /**
   * An advisor's advice in one review, given after its model requests. Default: none, so a
   * review leaves nothing behind.
   */
  advise?: (review: AdvisorReviewRequest, input: AgentStartInput) => ScriptedAdvice[];
  /** Model requests an advisor makes in one review. Default 1. */
  reviewTurns?: (review: AdvisorReviewRequest, input: AgentStartInput) => number;
  /** What each `advise` call returned. */
  onAdvised?: (outcome: ToolOutcome, review: AdvisorReviewRequest) => void;
}

/**
 * One `advise` call. The tool takes only the severity and the note; the other fields are sent as
 * written, to show that the Coordinator refuses a target or command id the model names.
 */
export interface ScriptedAdvice {
  severity: 'nit' | 'concern' | 'blocker';
  note: string;
  criterion?: string;
  targetExecutionId?: string;
  commandId?: string;
}

export function defaultReply(turn: number, input: AgentStartInput, permit: RequestPermit): string {
  const inputs = input.inputs.map((i) => `${i.name}@${i.artifactVersionId ?? 'run_input'}`);
  const lines = [
    `${input.role.name} (${input.nodeId}) turn ${turn}`,
    `inputs: ${inputs.join(', ') || 'none'}`,
  ];
  if (permit.directives.length === 0) lines.push('directives: none');
  for (const d of permit.directives) lines.push(`directive ${d.directiveId}: ${d.text}`);
  return lines.join('\n');
}

class Cancelled extends Error {}

/**
 * Deterministic AgentAdapter (Test-Strategy §3). It never decides domain state:
 * every request, tool call and result goes through the host.
 */
export class ScriptedAgentAdapter implements AgentAdapter {
  private readonly options: ScriptedAgentOptions;

  constructor(options: ScriptedAgentOptions) {
    this.options = options;
  }

  private reviewOf(input: AgentStartInput): string {
    const chosen = this.options.review?.(input);
    if (chosen !== undefined && !VERDICTS.has(chosen)) return chosen;
    const verdict = chosen ?? (input.round !== null && input.round <= 1 ? 'revise' : 'pass');
    return scriptedReview(input, verdict);
  }

  async start(input: AgentStartInput, host: AgentHost): Promise<AgentHandle> {
    let cancelled = false;
    const checkpoint = () => {
      if (cancelled) throw new Cancelled();
    };
    const reply = this.options.reply ?? defaultReply;

    const collaboration = this.options.collaborate ?? true;
    const tools = input.role.allowedCollaborationTools;

    let lastModelCallId: string | undefined;
    /** One model request through the host: permit, reply, streamed text, observation. */
    const request = async (turn: number, extra: string[]): Promise<string> => {
      checkpoint();
      const permit = await host.prepareModelRequest();
      lastModelCallId = permit.modelCallId;
      checkpoint();
      await host.modelRequestDispatched?.(permit.modelCallId);
      await this.options.beforeReply?.(turn, input);
      checkpoint();
      const appended = this.options.appendNotes ?? true;
      const text = [reply(turn, input, permit, extra), ...(appended ? extra : [])].join('\n');
      // Stream the reply in a few pieces, as a model would, before reporting it.
      for (const [chunkIndex, piece] of chunks(text).entries()) {
        host.streamText({ modelCallId: permit.modelCallId, chunkIndex, text: piece });
      }
      await host.observe({
        kind: 'model_completed',
        modelCallId: permit.modelCallId,
        text,
        usage: { inputTokens: null, outputTokens: text.length },
      });
      return text;
    };

    // The review the Coordinator ended because it used up its model requests.
    let endedReview: string | null = null;

    const run = async (): Promise<AgentSettlement> => {
      try {
        const scripted = await this.options.script?.(input, host);
        if (scripted) return scripted;
        const notes: string[] = [];

        // An advisor reviews what it is handed, one review at a time, until it is told it is done.
        if (input.assignment.kind === 'advisor' && host.nextReview) {
          for (;;) {
            const review = await host.nextReview();
            checkpoint();
            if (!review) return { outcome: 'succeeded' };
            const turns = this.options.reviewTurns?.(review, input) ?? 1;
            for (let turn = 1; turn <= turns && endedReview !== review.reviewId; turn++)
              await request(turn, [review.text]);
            checkpoint();
            if (endedReview === review.reviewId) continue;
            for (const advice of this.options.advise?.(review, input) ?? []) {
              const outcome = await host.invokeTool({ name: 'advise', args: { ...advice } });
              this.options.onAdvised?.(outcome, review);
              checkpoint();
            }
          }
        }

        // A responder answers its question and is done.
        if (collaboration && input.assignment.kind === 'question' && tools.includes('reply')) {
          const answer = await request(1, [`answers ${input.assignment.questionId}`]);
          checkpoint();
          const replied = await host.invokeTool({
            name: 'reply',
            args: { questionId: input.assignment.questionId, body: answer, evidenceRefs: [] },
          });
          return replied.ok ? { outcome: 'succeeded' } : failed(replied.error);
        }

        // Delegate on the first round; repairs reuse the evidence instead of spawning again.
        const delegateTo = input.capabilities.delegateTo[0];
        let delegated = false;
        if (
          collaboration &&
          delegateTo &&
          tools.includes('spawn_subagents') &&
          (input.round ?? 1) === 1
        ) {
          const spawned = await host.invokeTool({
            name: 'spawn_subagents',
            args: {
              tasks: [1, 2].map((part) => ({
                targetNodeId: delegateTo.nodeId,
                title: `Sources for part ${part}`,
                brief: `Find primary sources for part ${part}.`,
              })),
            },
          });
          if (!spawned.ok) return failed(spawned.error);
          delegated = true;
          checkpoint();
          let children: { artifactVersionIds: string[] }[];
          for (;;) {
            const awaited = await host.invokeTool({
              name: 'await_tasks',
              args: { taskIds: spawned.result.taskIds as string[] },
            });
            if (!awaited.ok) return failed(awaited.error);
            const questions = (awaited.result.parentQuestions ?? []) as ParentQuestionMessage[];
            if (!questions.length) {
              children = awaited.result.tasks as { artifactVersionIds: string[] }[];
              break;
            }
            for (const question of questions) {
              const answer = await request(1, [`Child question (agent data): ${question.body}`]);
              checkpoint();
              const answered = await host.invokeTool({
                name: 'reply',
                args: { questionId: question.questionId, body: answer, evidenceRefs: [] },
              });
              if (!answered.ok) return failed(answered.error);
            }
          }
          for (const versionId of children.flatMap((c) => c.artifactVersionIds)) {
            const read = await host.invokeTool({
              name: 'read_artifact',
              args: { artifactVersionId: versionId },
            });
            if (read.ok) notes.push(`read ${versionId}`);
          }
        }

        // Ask the first callable responder, and use the answer.
        const askTo = input.capabilities.askTo[0];
        if (collaboration && askTo && tools.includes('ask')) {
          checkpoint();
          const asked = await host.invokeTool({
            name: 'ask',
            args: {
              targetNodeId: askTo.nodeId,
              body: 'Which source supports the main claim?',
              artifactRefs: input.inputs.flatMap((i) =>
                i.artifactVersionId ? [i.artifactVersionId] : [],
              ),
            },
          });
          if (asked.ok) {
            const result = asked.result as { outcome: string; body?: string };
            notes.push(
              result.outcome === 'answered'
                ? `answer: ${result.body}`
                : `no answer (${result.outcome})`,
            );
          } else if (asked.error.code === 'LIMIT_REACHED') {
            notes.push('no answer (question limit reached)');
          } else {
            return failed(asked.error);
          }
        }

        let text = '';
        for (let turn = 1; turn <= this.options.turns; turn++) {
          text = await request(turn, turn === this.options.turns ? notes : []);
        }
        if (input.role.outputContract === 'review') text = this.reviewOf(input);
        checkpoint();
        // A role with file tools keeps its reply in the working copy as well: it reads
        // the file first when it exists, as the broker requires, then writes it. A lead that
        // delegated leaves the files to its delegates.
        if (
          !delegated &&
          (input.role.allowedWorkTools as readonly string[]).includes('write_file')
        ) {
          const path = `notes/${input.nodeId}.md`;
          const listed = await host.invokeTool({ name: 'list_files', args: { path: 'notes' } });
          const exists =
            listed.ok &&
            ((listed.result.files ?? []) as { path: string }[]).some((f) => f.path === path);
          if (exists) await host.invokeTool({ name: 'read_file', args: { path } });
          checkpoint();
          await host.invokeTool({ name: 'write_file', args: { path, text: `${text}\n` } });
        }
        // a final-reply role's last reply is its answer; the Coordinator publishes it.
        if (input.role.answer === 'final_reply' && lastModelCallId)
          return { outcome: 'succeeded', finalTextModelCallId: lastModelCallId };
        const written = await host.invokeTool({ name: 'write_artifact', args: { text } });
        if (!written.ok) return failed(written.error);
        checkpoint();
        const artifactVersionId = written.result.artifactVersionId;
        const submitted = await host.invokeTool({
          name: 'submit_result',
          args: { artifactVersionIds: [artifactVersionId] },
        });
        if (!submitted.ok) return failed(submitted.error);
        return { outcome: 'succeeded' };
      } catch (error) {
        if (error instanceof Cancelled) return { outcome: 'cancelled' };
        return { outcome: 'failed', error: String(error) };
      }
    };

    const settlement = this.options.simulated
      ? run().then((settled) => ({ ...settled, simulated: true as const }))
      : run();
    return {
      cancel: async () => {
        cancelled = true;
      },
      waitForSettlement: () => settlement,
      endReview: (reviewId) => {
        endedReview = reviewId;
      },
    };
  }
}

const VERDICTS = new Set(['pass', 'revise', 'inconclusive']);

function scriptedReview(input: AgentStartInput, verdict: string): string {
  const target =
    input.inputs.find((i) => i.name === 'draft' && i.artifactVersionId)?.artifactVersionId ??
    input.inputs.find((i) => i.artifactVersionId)?.artifactVersionId;
  return JSON.stringify({
    targetArtifactVersionId: target,
    criteriaVersionId: input.criteriaVersionId,
    verdict,
    issues:
      verdict === 'revise'
        ? [
            {
              criterionId: 'c1',
              reason: 'Cite a primary source for the main claim.',
              severity: 'required',
              evidenceRefs: [],
            },
          ]
        : [],
    evidenceRefs: [],
  });
}

function failed(error: { code: string; message: string }): AgentSettlement {
  return { outcome: 'failed', error: `${error.code}: ${error.message}` };
}

function chunks(text: string, count = 3): string[] {
  const size = Math.max(1, Math.ceil(text.length / count));
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

import type { EventPayload } from '@corral/contracts';
import type { CompiledPlan, PlanStep, PlanTarget } from './compiler/index.ts';

// GraphRunner port. A runner only walks the compiled plan and
// asks the Coordinator to act: it never owns Task state, usage or artifacts. Each activation
// is identified by (nodeId, iteration), which the Coordinator turns into an activation key so a
// replayed or retried step cannot start a second Task.

export interface IterationRef {
  loopId: string;
  /** 1-based round number inside the Loop. */
  no: number;
}

export type StepOutcome = { ok: true } | { ok: false; reason: string; automaticRetry?: false };

/** Why a round that asked to repeat may end its Loop: its round cap or a stall. */
export type LoopStop = 'cap_reached' | 'stalled';

/** How a Loop round ended: through `repeat` (revise), `exit` (pass), or why it stopped. */
export type RoundOutcome = 'pass' | 'revise' | 'inconclusive' | 'cancelled' | LoopStop;

type DefaultStopReason = Extract<
  EventPayload<'workflow.default_selected'>,
  { action: 'stop_branch' }
>['reasonCode'];
export class FlowBranchFailure extends Error {
  readonly nodeId: string;
  readonly reasonCode: DefaultStopReason;
  readonly defaultEventId: string;
  constructor(nodeId: string, reasonCode: DefaultStopReason, defaultEventId: string) {
    super(reasonCode);
    this.nodeId = nodeId;
    this.reasonCode = reasonCode;
    this.defaultEventId = defaultEventId;
  }
}

export interface BranchArm {
  workspace?: { splitActivationId: string; armIndex: number };
  lineage?: readonly { splitActivationId: string; armIndex: number }[];
  splitActivationId: string;
  armIndex: number;
}

export interface RunnerCallbacks {
  abandon?(
    steps: StepRef[],
    loops: { loopId: string; no: number }[],
    reason?: string,
  ): Promise<void>;
  split?(splitActivationId: string, targets: PlanTarget[]): Promise<void>;
  /** Runs one scheduled agent step to a settled result. */
  activate(nodeId: string, iteration: IterationRef | null, arm?: BranchArm): Promise<StepOutcome>;
  /**
   * Returns the branch port a Decision takes (`pass`, `revise`, a route id, …), or null when the
   * person stopped the run there instead of choosing.
   */
  decide(nodeId: string, iteration: IterationRef | null, arm?: BranchArm): Promise<string | null>;
  finalize(outputNodeId: string): Promise<void>;
  loopEntered(loopId: string, no: number, arm?: BranchArm): Promise<void>;
  /**
   * A round asks to repeat. The Coordinator checks the Loop's round cap and stall detection and,
   * when one is reached, applies the Loop's limit policy: null opens another round, a reason
   * means the Loop is exhausted (docs/specs/features/team-graph.md, "루프 실행").
   */
  loopCheck(loopId: string, round: number): Promise<LoopStop | null>;
  loopLeft(loopId: string, no: number, outcome: RoundOutcome): Promise<void>;
  /**
   * A Join lets one path continue. For `any`, `stopped` names the step each other branch was on
   * and `loops` the Loop rounds they had opened: the Coordinator cancels that work, withdraws
   * what it waits on and ends those rounds as cancelled.
   */
  joined(
    joinId: string,
    iteration: IterationRef | null,
    stopped: StepRef[],
    loops: { loopId: string; no: number }[],
    fork?: { splitActivationId: string; winningArmIndex: number | null; isolated: boolean },
  ): Promise<void>;
}

/** One step as one branch runs it: the node and the round it is in. */
export interface StepRef {
  creatingSplit?: string;
  applyingSplit?: string;
  nodeId: string;
  iteration: IterationRef | null;
}

export type RunnerResult =
  | { kind: 'flow_stopped'; nodeId: string; reasonCode: DefaultStopReason; defaultEventId: string }
  | { kind: 'finished'; outputNodeId: string }
  | { kind: 'failed'; nodeId: string; reason: string }
  | { kind: 'rejected'; nodeId: string }
  /** A Loop was exhausted and has no `exhausted` path: the run fails. */
  | { kind: 'exhausted'; loopId: string; reason: LoopStop }
  /** A Decision took a branch that has no edge, such as review `inconclusive`. */
  | { kind: 'needs_user'; nodeId: string; branch: string }
  | { kind: 'stopped' };

/** The part of AbortSignal a runner reads; core stays free of DOM and Node globals. */
export interface StopSignal {
  readonly aborted: boolean;
}

export interface GraphRunner {
  run(plan: CompiledPlan, callbacks: RunnerCallbacks, signal?: StopSignal): Promise<RunnerResult>;
}

/** Branches that end the run instead of following an edge when nothing is connected. */
const TERMINAL_BRANCHES: Record<string, (nodeId: string) => RunnerResult> = {
  reject: (nodeId) => ({ kind: 'rejected', nodeId }),
};

/**
 * Where a step leads: every target of the port it took (more than one starts parallel branches;
 * `port` is `node\u0000port`, as a Join's `gathers` names it), or how the run ends.
 */
export type StepResult =
  | { next: PlanTarget[]; port: string; missing?: FlowBranchFailure }
  | { end: RunnerResult };

/** Where a run starts: a box is entered, any other step is run. */
export function entryTarget(plan: CompiledPlan): PlanTarget {
  const kind = plan.steps[plan.entryNodeId]?.kind;
  return { nodeId: plan.entryNodeId, port: kind === 'loop' || kind === 'team' ? 'enter' : 'in' };
}

/** Whether `nodeId` sits somewhere inside the box `boxId`. */
function inside(plan: CompiledPlan, nodeId: string, boxId: string): boolean {
  for (let box = plan.boxes[nodeId]?.parentId ?? null; box; box = plan.boxes[box]?.parentId ?? null)
    if (box === boxId) return true;
  return false;
}

function submissionRule(plan: CompiledPlan, target: PlanTarget) {
  const step = plan.steps[target.nodeId];
  return (
    step?.kind === 'decision' &&
    step.rule === 'required_tasks_submitted' &&
    !!step.branches.no?.length
  );
}

export async function executeStep(
  plan: CompiledPlan,
  step: PlanStep,
  port: PlanTarget['port'],
  rounds: Record<string, number>,
  callbacks: RunnerCallbacks,
): Promise<StepResult> {
  const iterationOf = (loopId: string | null): IterationRef | null =>
    loopId ? { loopId, no: rounds[loopId] ?? 1 } : null;
  const goTo = (next: PlanTarget[] | undefined, port: string): StepResult =>
    next?.length
      ? { next, port: `${step.nodeId}\u0000${port}` }
      : { end: { kind: 'failed', nodeId: step.nodeId, reason: 'no next step' } };
  const leave = async (loopId: string, outcome: RoundOutcome) => {
    await callbacks.loopLeft(loopId, rounds[loopId] ?? 1, outcome);
    delete rounds[loopId];
  };
  /** Control reached this box's exit (or a Loop's repeat) from deeper inside: close inner rounds. */
  const closeInner = async (boxId: string) => {
    const open = Object.keys(rounds).filter((id) => id !== boxId && inside(plan, id, boxId));
    // Innermost first: a Loop inside another closes before it.
    open.sort((a, b) => Number(inside(plan, a, b)) - Number(inside(plan, b, a))).reverse();
    for (const id of open) await leave(id, 'pass');
  };

  switch (step.kind) {
    case 'agent': {
      // The Coordinator has already spent the step's retries; a connected error port takes over.
      let outcome: StepOutcome;
      try {
        outcome = await callbacks.activate(step.nodeId, iterationOf(step.loopId));
      } catch (error) {
        if (
          !(error instanceof FlowBranchFailure) ||
          error.reasonCode !== 'required_task_stopped' ||
          !step.next.some((t) => submissionRule(plan, t))
        )
          throw error;
        return { next: step.next, port: step.nodeId + '\u0000out', missing: error };
      }
      if (!outcome.ok) {
        if (step.error.length) return goTo(step.error, 'error');
        return { end: { kind: 'failed', nodeId: step.nodeId, reason: outcome.reason } };
      }
      return goTo(step.next, 'out');
    }
    case 'decision': {
      const branch = await callbacks.decide(step.nodeId, iterationOf(step.loopId));
      if (branch === null) return { end: { kind: 'rejected', nodeId: step.nodeId } };
      if (step.branches[branch]?.length) return goTo(step.branches[branch], branch);
      if (step.loopId && branch === 'inconclusive') {
        await callbacks.loopLeft(step.loopId, rounds[step.loopId] ?? 1, 'inconclusive');
      }
      // A route that happens to be named `reject` is a route, not a stop.
      const terminal = step.mode === 'router' ? undefined : TERMINAL_BRANCHES[branch];
      return {
        end: terminal?.(step.nodeId) ?? {
          kind: 'needs_user',
          nodeId: step.nodeId,
          branch,
        },
      };
    }
    case 'loop': {
      const loopId = step.nodeId;
      if (port === 'enter') {
        const no = loopId === plan.entryNodeId ? (plan.entryRound ?? 1) : 1;
        rounds[loopId] = no;
        await callbacks.loopEntered(loopId, no);
        return goTo(step.body, 'body');
      }
      await closeInner(loopId);
      const done = rounds[loopId] ?? 1;
      if (port === 'repeat') {
        const stop = await callbacks.loopCheck(loopId, done);
        if (stop) {
          await leave(loopId, stop);
          if (step.exhausted.length) return goTo(step.exhausted, 'exhausted');
          return { end: { kind: 'exhausted', loopId, reason: stop } };
        }
        await callbacks.loopLeft(loopId, done, 'revise');
        rounds[loopId] = done + 1;
        await callbacks.loopEntered(loopId, done + 1);
        return goTo(step.body, 'body');
      }
      await leave(loopId, 'pass');
      return goTo(step.next, 'next');
    }
    case 'join':
      // A Join that gathers branches is the walker's; one fed by a single branch passes on.
      if (step.gathers) throw new Error(`${step.nodeId} gathers branches; the walker joins them`);
      return goTo(step.next, 'out');
    case 'team': {
      // A run keeps its reference Teams expanded into inline ones (planRun).
      if (step.source === 'reference') throw new Error(`${step.nodeId} was not expanded`);
      if (port === 'enter') return goTo(step.body, 'body');
      // A member reached exit, perhaps from inside a Loop in the Team: close those rounds.
      await closeInner(step.nodeId);
      return goTo(step.next, 'next');
    }
    case 'output':
      await callbacks.finalize(step.nodeId);
      return { end: { kind: 'finished', outputNodeId: step.nodeId } };
  }
}

/** Every target a step can lead to, for runners that declare edges up front. */
export function targetsOf(step: PlanStep): PlanTarget[] {
  switch (step.kind) {
    case 'agent':
      return [...step.next, ...step.error];
    case 'decision':
      return Object.values(step.branches).flat();
    case 'loop':
      return [...step.body, ...step.next, ...step.exhausted];
    case 'team':
      return [...step.body, ...step.next];
    case 'join':
      return step.next;
    case 'output':
      return [];
  }
}

/** Whether a plan ever runs two branches at once. */
export function hasParallel(plan: CompiledPlan): boolean {
  return Object.values(plan.steps).some(
    (step) =>
      (step.kind === 'join' && step.gathers !== null) ||
      targetsByPort(step).some((targets) => targets.length > 1),
  );
}

function targetsByPort(step: PlanStep): PlanTarget[][] {
  switch (step.kind) {
    case 'agent':
      return [step.next, step.error];
    case 'decision':
      return Object.values(step.branches);
    case 'loop':
      return [step.body, step.next, step.exhausted];
    case 'team':
      return [step.body, step.next];
    case 'join':
      return [step.next];
    case 'output':
      return [];
  }
}

/** The branch a token is on: one entry per fan-out it has not yet rejoined, innermost last. */
interface Fork {
  port: string;
  /** Each time a port fans out is a new instance; its branches share it. */
  instance: number;
  isolated: boolean;
  index: number;
  /** Loops open when it fanned out, which stopping a branch must leave alone. */
  loops: string[];
}

interface Token {
  missing?: FlowBranchFailure;
  target: PlanTarget;
  rounds: Record<string, number>;
  /** The marker of each Loop round the token is in, as the walk gave it when the round opened. */
  marks: Record<string, object>;
  forks: Fork[];
  current: StepRef | null;
  stopped: boolean;
}

/**
 * A request that acts no more: its branch was stopped, or the Loop round it was made in has
 * ended. The walker throws it for a branch it has dropped and the Coordinator for a request
 * it drops. It is never the run's failure, whenever it surfaces.
 */
export class BranchStopped extends Error {
  constructor() {
    super('branch stopped');
  }
}

export async function walkPlan(
  plan: CompiledPlan,
  callbacks: RunnerCallbacks,
  signal?: StopSignal,
): Promise<RunnerResult> {
  let instances = 0;
  const live: Token[] = [];
  const joins = new Map<string, { arrived: Set<number>; fired: boolean }>();
  let result: RunnerResult | null = null;
  let failure: { error: unknown } | null = null;
  let settle = () => {};
  const done = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const finish = (end: RunnerResult) => {
    if (!result && !failure) result = end;
    settle();
  };
  const iterationOf = (token: Token, loopId: string | null): IterationRef | null =>
    loopId ? { loopId, no: token.rounds[loopId] ?? 1 } : null;
  /** One marker per Loop whose round is open, made when the round opens. */
  const opened = new Map<string, object>();

  /**
   * Whether a branch is still in every Loop round it holds: false once one has ended. A Loop
   * that has opened another round since means a plan the compiler should have refused.
   */
  const inRound = (token: Token): boolean => {
    let ended = false;
    for (const [loopId, mark] of Object.entries(token.marks)) {
      const current = opened.get(loopId);
      if (current === mark) continue;
      if (current)
        throw new Error(`Loop ${loopId} opened another round while a branch was in the one before`);
      ended = true;
    }
    return !ended;
  };

  /**
   * A stopped branch, or one whose round has ended, reaches the Coordinator no more, whatever
   * it was in the middle of. Round markers follow the calls as they are made.
   */
  const guarded = (token: Token): RunnerCallbacks =>
    Object.fromEntries(
      Object.entries(callbacks).map(([name, fn]) => [
        name,
        (...args: unknown[]) => {
          if (token.stopped || result || failure) throw new BranchStopped();
          if (!inRound(token)) throw new BranchStopped();
          const loopId = args[0] as string;
          if (name === 'loopEntered') {
            const mark = {};
            opened.set(loopId, mark);
            token.marks[loopId] = mark;
          } else if (name === 'loopLeft') {
            opened.delete(loopId);
            delete token.marks[loopId];
          }
          if (name === 'activate' || name === 'decide' || name === 'loopEntered') {
            const fork = token.forks.at(-1);
            if (fork) {
              const lineage = token.forks.map((f) => ({
                splitActivationId: 'split_' + f.instance,
                armIndex: f.index,
              }));
              const isolated = token.forks.findLast((f) => f.isolated);
              args.push({
                ...lineage.at(-1),
                lineage,
                ...(isolated
                  ? {
                      workspace: {
                        splitActivationId: 'split_' + isolated.instance,
                        armIndex: isolated.index,
                      },
                    }
                  : {}),
              });
            }
          }
          return (fn as (...a: unknown[]) => unknown).apply(callbacks, args);
        },
      ]),
    ) as unknown as RunnerCallbacks;

  let firstDead: FlowBranchFailure | undefined;
  const lost = new Map<number, Map<number, FlowBranchFailure>>();
  const gathersAny = new Set(
    Object.values(plan.steps).flatMap((step) =>
      step.kind === 'join' && step.policy === 'any' && step.gathers ? [step.gathers.port] : [],
    ),
  );
  const lose = async (token: Token, cause: FlowBranchFailure) => {
    token.stopped = true;
    const victims: Token[] = [token];
    const stopped: StepRef[] = [];
    for (const fork of [...token.forks].reverse()) {
      const arms = lost.get(fork.instance) ?? new Map<number, FlowBranchFailure>();
      arms.set(fork.index, cause);
      lost.set(fork.instance, arms);
      if (
        gathersAny.has(fork.port) &&
        live.some(
          (other) =>
            !other.stopped &&
            other.forks.some((f) => f.instance === fork.instance && !arms.has(f.index)),
        )
      )
        break;
      for (const other of live) {
        if (other.stopped || !other.forks.some((f) => f.instance === fork.instance)) continue;
        other.stopped = true;
        victims.push(other);
        if (other.current) stopped.push(other.current);
      }
    }
    const close = new Map<string, number>();
    for (const victim of victims)
      for (const [loopId, mark] of Object.entries(victim.marks)) {
        if (
          opened.get(loopId) !== mark ||
          live.some((other) => !other.stopped && other.marks[loopId] === mark)
        )
          continue;
        opened.delete(loopId);
        close.set(loopId, victim.rounds[loopId]!);
      }
    if (!live.some((other) => !other.stopped)) firstDead = cause;
    await callbacks.abandon?.(
      stopped,
      [...close].map(([loopId, no]) => ({ loopId, no })),
      cause.reasonCode,
    );
  };

  const spawn = (token: Token) => {
    live.push(token);
    // A new branch starts once the one that fanned out has started its own next step.
    Promise.resolve()
      .then(() => walk(token))
      .catch(async (error: unknown) => {
        // A dropped request is no failure. Any other error is the branch's own, and the run's:
        // a round that closes while it surfaces does not unmake it.
        if (error instanceof BranchStopped || token.stopped || result || failure) return;
        if (error instanceof FlowBranchFailure) {
          if (inRound(token)) await lose(token, error);
          return;
        }
        throw error;
      })
      .catch((error: unknown) => {
        failure = { error };
        settle();
      })
      .finally(() => {
        live.splice(live.indexOf(token), 1);
        if (live.length === 0) settle();
      });
  };

  const isolatedPorts = new Set(
    Object.values(plan.steps).flatMap((step) =>
      step.kind === 'join' && step.branchWorktrees === 'isolated' && step.gathers
        ? [step.gathers.port]
        : [],
    ),
  );
  /** Moves a token on to where a step led, starting the other branches of a fan-out. */
  const advance = (token: Token, next: PlanTarget[], port: string, instance: number) => {
    const [first, ...rest] = next as [PlanTarget, ...PlanTarget[]];
    if (rest.length === 0) {
      token.target = first;
      return;
    }
    // A fan-out into a Loop's repeat is a plan the compiler refuses: no branch of it starts.
    const repeats = next.filter((target) => target.port === 'repeat').map((t) => t.nodeId);
    if (repeats.length)
      throw new Error(
        `a fan-out from ${port.split('\u0000')[0]} reaches the repeat of Loop ${repeats.join(', ')}`,
      );
    const fork = {
      port,
      instance,
      loops: Object.keys(token.rounds),
      isolated: isolatedPorts.has(port),
    };
    const parent = { rounds: token.rounds, marks: token.marks, forks: token.forks };
    rest.forEach((target, i) => {
      spawn({
        target,
        missing: token.missing,
        rounds: { ...parent.rounds },
        marks: { ...parent.marks },
        forks: [...parent.forks, { ...fork, index: i + 1 }],
        current: null,
        stopped: false,
      });
    });
    token.target = first;
    token.rounds = { ...parent.rounds };
    token.marks = { ...parent.marks };
    token.forks = [...parent.forks, { ...fork, index: 0 }];
  };

  /** A branch reaches a Join that gathers: true when this token goes on past it. */
  const arrive = async (token: Token, step: Extract<PlanStep, { kind: 'join' }>) => {
    const gathers = step.gathers as { port: string; width: number };
    const fork = token.forks.at(-1);
    if (fork?.port !== gathers.port)
      throw new Error(`${step.nodeId} was reached outside the fan-out it gathers`);
    const key = `${step.nodeId}@${fork.instance}`;
    const entry = joins.get(key) ?? { arrived: new Set<number>(), fired: false };
    joins.set(key, entry);
    if (entry.fired) return false;
    const missing = lost.get(fork.instance)?.values().next().value;
    if (step.policy === 'all' && missing) {
      await lose(token, missing);
      return false;
    }
    entry.arrived.add(fork.index);
    const iteration = iterationOf(token, step.loopId);
    const activation = {
      splitActivationId: 'split_' + fork.instance,
      winningArmIndex: step.policy === 'any' ? fork.index : null,
      isolated: fork.isolated,
    };
    if (step.policy === 'all' && entry.arrived.size < gathers.width) return false;
    entry.fired = true;
    if (step.policy === 'all') {
      await guarded(token).joined(step.nodeId, iteration, [], [], activation);
    } else {
      const stopped: StepRef[] = [];
      const loops = new Map<string, number>();
      for (const other of live) {
        const theirs = other.forks.find((f) => f.instance === fork.instance);
        // A branch another Join already stopped is not stopped again, nor its rounds read.
        if (other === token || other.stopped || !theirs || theirs.index === fork.index) continue;
        other.stopped = true;
        if (other.current) stopped.push(other.current);
        for (const [loopId, no] of Object.entries(other.rounds))
          if (!theirs.loops.includes(loopId)) loops.set(loopId, no);
      }
      // Their rounds end here: no branch is in them any more.
      for (const loopId of loops.keys()) opened.delete(loopId);
      // Innermost first: a Loop inside another ends before it.
      const ordered = [...loops].sort(
        ([a], [b]) => Number(inside(plan, b, a)) - Number(inside(plan, a, b)),
      );
      await guarded(token).joined(
        step.nodeId,
        iteration,
        stopped,
        ordered.map(([loopId, no]) => ({ loopId, no })),
        activation,
      );
    }
    token.forks = token.forks.slice(0, -1);
    return true;
  };

  const walk = async (token: Token) => {
    for (;;) {
      if (token.stopped || result || failure) return;
      // Before a Join can touch another branch: a branch whose round has ended goes no further.
      if (!inRound(token)) return;
      if (signal?.aborted) return finish({ kind: 'stopped' });
      const step: PlanStep | undefined = plan.steps[token.target.nodeId];
      if (!step) throw new Error(`plan has no step ${token.target.nodeId}`);
      if (token.missing && !submissionRule(plan, token.target)) throw token.missing;
      delete token.missing;
      let outcome: StepResult;
      if (step.kind === 'join' && step.gathers) {
        if (token.forks.at(-1)?.isolated)
          token.current = {
            nodeId: step.nodeId,
            iteration: iterationOf(token, step.loopId),
            applyingSplit: 'split_' + token.forks.at(-1)!.instance,
          };
        if (!(await arrive(token, step))) return;
        outcome = { next: step.next, port: `${step.nodeId}\u0000out` };
      } else {
        token.current = { nodeId: step.nodeId, iteration: iterationOf(token, step.loopId) };
        outcome = await executeStep(plan, step, token.target.port, token.rounds, guarded(token));
      }
      token.current = null;
      if (token.stopped || result || failure) return;
      // A branch whose round ended meanwhile neither ends the run nor goes on.
      if (!inRound(token)) return;
      // A step that settles after a stop must not start the next one.
      if (signal?.aborted) return finish({ kind: 'stopped' });
      if ('end' in outcome) return finish(outcome.end);
      const instance = outcome.next.length > 1 ? ++instances : 0;
      if (instance && isolatedPorts.has(outcome.port)) {
        if (!callbacks.split) throw new Error('isolated branch host unavailable');
        token.current = {
          nodeId: step.nodeId,
          iteration: iterationOf(token, step.loopId),
          creatingSplit: 'split_' + instance,
        };
        await callbacks.split(token.current.creatingSplit!, outcome.next);
        token.current = null;
        if (token.stopped || result || failure || !inRound(token)) return;
        if (signal?.aborted) return finish({ kind: 'stopped' });
      }
      if (outcome.missing) token.missing = outcome.missing;
      advance(token, outcome.next, outcome.port, instance);
    }
  };

  spawn({
    target: entryTarget(plan),
    rounds: {},
    marks: {},
    forks: [],
    current: null,
    stopped: false,
  });
  await done;
  if (failure) throw (failure as { error: unknown }).error;
  if (!result && firstDead)
    return {
      kind: 'flow_stopped',
      nodeId: firstDead.nodeId,
      reasonCode: firstDead.reasonCode,
      defaultEventId: firstDead.defaultEventId,
    };
  if (!result) throw new Error('every branch stopped without ending the run');
  return result;
}

export class SequentialPlanRunner implements GraphRunner {
  run(plan: CompiledPlan, callbacks: RunnerCallbacks, signal?: StopSignal): Promise<RunnerResult> {
    return walkPlan(plan, callbacks, signal);
  }
}

import type { AgentStartInput, DeliveredDirective, RequestPermit } from '@corral/contracts';
import { simulatedReply } from '@corral/testkit';

// Simulated replies for the demo. They are fixed text, marked as simulated, and
// built only from what the runtime handed the execution: its inputs, its assignment, the
// collaboration results (notes) and the directives delivered to its requests. A directive
// shows up from the request it was delivered in onward, never before.

/** Model requests per simulated execution; the last one carries the submitted text. */
export const DEMO_TURNS = 2;

export type DemoReply = (
  turn: number,
  input: AgentStartInput,
  permit: RequestPermit,
  notes: readonly string[],
) => string;

export function createDemoReply({
  korean = () => false,
  example,
}: {
  korean?: () => boolean;
  example?: (input: AgentStartInput) => string | undefined;
} = {}): DemoReply {
  // Directives already delivered to each execution stay in its later requests' context.
  const delivered = new Map<string, DeliveredDirective[]>();
  return (turn, input, permit) => {
    if (input.meeting) return simulatedReply(turn, input);
    const directives = [...(delivered.get(input.executionId) ?? []), ...permit.directives];
    delivered.set(input.executionId, directives);
    // A responder answers in its one request (ScriptedAgentAdapter); others use DEMO_TURNS.
    const last = input.assignment.kind === 'question' ? 1 : DEMO_TURNS;
    const ko = korean();
    const prepared = example?.(input);
    const header = ko
      ? '> 시뮬레이션 응답입니다. 실제 모델을 호출하지 않았습니다.'
      : `> Simulated ${input.agent.name} reply, request ${turn} of ${last}. No model was called.`;
    const body = turn < last ? progress(input, ko) : (prepared ?? final(input, ko));
    return [prepared ? '' : header, instructions(directives, ko), body]
      .filter(Boolean)
      .join('\n\n');
  };
}

function instructions(directives: readonly DeliveredDirective[], ko: boolean): string {
  if (directives.length === 0) return '';
  return [
    ko ? '**지시를 반영했습니다**' : '**Following your instructions**',
    ...directives.map((d) => `- “${d.text}” (${d.directiveId})`),
  ].join('\n');
}

const START_FROM = '\n\nStart from this earlier version:\n';

/** A short greeting stays plan-free. This phrase asks the demo to publish a real checklist. */
const DEMO_PLAN_MARK = '단계별';

const DEMO_PLAN_TITLES = [
  '예시 · 관련 코드 확인',
  '예시 · 변경 계획 작성',
  '예시 · 채팅 레이아웃 수정',
  '예시 · 회귀 테스트',
  '예시 · 결과 정리',
  '예시 · 화면 확인',
  '예시 · 기록 남기기',
] as const;
const DEMO_PLAN_STEPS = [0, 1, 2, 3, 4, 5, 6, 7] as const;

export function demoPlansFor(input: AgentStartInput): boolean {
  if (input.purpose !== 'main') return false;
  if (!input.agent.allowedCollaborationTools.includes('update_plan')) return false;
  const raw = input.inputs.find((item) => item.name === 'brief')?.text ?? '';
  const at = raw.indexOf(START_FROM);
  const request = (at === -1 ? raw : raw.slice(0, at)).trim();
  return request.includes(DEMO_PLAN_MARK);
}

/** Step 0 is 0/7 with the first item in progress; later steps complete that many items. */
export function demoPlanUpdate(step: (typeof DEMO_PLAN_STEPS)[number], criteriaVersionId: string) {
  return {
    scope: 'execution' as const,
    expectedRevision: step,
    criteriaVersionId,
    items: DEMO_PLAN_TITLES.map((title, index) => ({
      id: `step_${index + 1}`,
      title,
      status:
        index < step
          ? ('completed' as const)
          : index === step
            ? ('in_progress' as const)
            : ('pending' as const),
    })),
  };
}

/** Publishes the checklist through the host. A failed update stops the sequence and leaves the reply path alone. */
export async function publishDemoPlan(
  input: AgentStartInput,
  host: {
    invokeTool(call: {
      name: 'update_plan';
      args: ReturnType<typeof demoPlanUpdate>;
    }): Promise<{ ok: boolean }>;
  },
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  stepDelayMs = 400,
): Promise<void> {
  for (const step of DEMO_PLAN_STEPS) {
    const updated = await host.invokeTool({
      name: 'update_plan',
      args: demoPlanUpdate(step, input.criteriaVersionId),
    });
    if (!updated.ok) return;
    if (step < DEMO_PLAN_TITLES.length) await wait(stepDelayMs);
  }
}

/** The person's own request. A later run's brief also carries the prior artifact; that tail stays model input and is not the answer. */
function workerAnswer(input: AgentStartInput, ko: boolean): string {
  const raw = input.inputs.find((i) => i.name === 'brief')?.text ?? '';
  const at = raw.indexOf(START_FROM);
  const request = (at === -1 ? raw : raw.slice(0, at)).trim();
  return request || (ko ? '요청 내용이 없습니다.' : 'No request text was given.');
}

function progress(input: AgentStartInput, ko: boolean): string {
  if (ko) return '요청을 읽고 답을 준비합니다.';
  const read = input.inputs.map((i) =>
    i.artifactVersionId ? `${i.name}@${i.artifactVersionId}` : i.name,
  );
  return `Reading ${read.join(', ') || 'the assignment'} and planning the answer.`;
}

function final(input: AgentStartInput, ko: boolean): string {
  const { assignment } = input;
  if (assignment.kind === 'question') {
    if (ko)
      return `**질문:** “${assignment.body}”\n\n각 프로젝트의 공식 문서가 근거입니다. 문서 이름을 밝히고, 확인되지 않은 내용은 가정으로 표시하세요.`;
    return [
      `**Question:** “${assignment.body}”`,
      "The main claim rests on each project's official documentation. Cite it by name, and mark anything it does not confirm as an assumption.",
    ].join('\n\n');
  }
  if (assignment.kind === 'delegated') {
    if (ko)
      return [
        '## 조사 메모',
        `맡은 일: ${assignment.brief}`,
        [
          '- 인용할 출처: 각 선택지의 공식 문서',
          '- 인용할 출처: 각 프로젝트가 공개한 제한과 릴리스 노트',
          '- 빈틈: 이 팀의 작업량으로 잰 성능 자료가 없습니다. 초안에 밝혀 두세요.',
        ].join('\n'),
      ].join('\n\n');
    return [
      `## Helper notes`,
      `Task: ${assignment.brief}`,
      [
        '- Source to cite: the official documentation of each option.',
        '- Source to cite: each project’s published limits and release notes.',
        '- Gap: there is no benchmark for this team’s workload. The draft should say so.',
      ].join('\n'),
    ].join('\n\n');
  }
  return workerAnswer(input, ko);
}

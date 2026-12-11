import type {
  ExternalPermissionPolicy,
  PermissionMode,
  UserAnswers,
  UserInputRequest,
} from '@corral/contracts';
import { type AcpPermissionToolCall, acpPermissionPolicy, unknownRecord } from './client-policy.ts';
import type { AcpSessionModeState } from './runtime-model.ts';

export function antigravitySessionModeId(
  mode: PermissionMode | undefined,
  modes?: AcpSessionModeState,
): string | undefined {
  if (mode === undefined) return undefined;
  return mode === 'auto' && modes?.availableModes.some((option) => option.id === 'auto')
    ? 'auto'
    : 'default';
}

export function antigravityPermissionPolicy(
  cwd: string,
  toolCall: AcpPermissionToolCall,
  originalMode?: PermissionMode,
): ExternalPermissionPolicy {
  const baseline = acpPermissionPolicy(cwd, toolCall);
  return (mode) => ((originalMode ?? mode) === 'auto' ? 'ask' : baseline(mode));
}

export function antigravityPermissionCommand(rawInput: unknown): string | undefined {
  const input = unknownRecord(rawInput);
  const command = input?.CommandLine ?? input?.command_line ?? input?.commandLine;
  return typeof command === 'string' && command.trim() ? command : undefined;
}

export function isAntigravityPermissionQuestion(toolCallId: unknown): boolean {
  return typeof toolCallId === 'string' && toolCallId.startsWith('interaction_');
}

interface PermissionQuestion {
  request: UserInputRequest;
  respond(answers: UserAnswers): { outcome: { outcome: 'selected'; optionId: string } } | null;
}

function boundedText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 3).replace(/[\uD800-\uDBFF]$/u, '')}...`;
}

export function antigravityPermissionQuestion(
  params: unknown,
  key: string,
): PermissionQuestion | undefined {
  const request = unknownRecord(params);
  const toolCall = unknownRecord(request?.toolCall);
  const offered = request?.options;
  if (
    !toolCall ||
    !isAntigravityPermissionQuestion(toolCall.toolCallId) ||
    !Array.isArray(offered) ||
    offered.length < 2 ||
    offered.length > 5
  )
    return undefined;

  const values = new Map<string, string>();
  const nativeIds = new Set<string>();
  const options: NonNullable<UserInputRequest['questions'][number]['options']> = [];
  for (const option of offered.map(unknownRecord)) {
    const nativeId = option?.optionId;
    if (typeof nativeId !== 'string' || !nativeId.trim() || nativeIds.has(nativeId))
      return undefined;
    nativeIds.add(nativeId);
    const id = `o${options.length + 1}`;
    const label = (typeof option?.name === 'string' && option.name.trim()) || nativeId.trim();
    values.set(id, nativeId);
    options.push({ id, label: boundedText(label, 200) });
  }
  const title =
    (typeof toolCall.title === 'string' && toolCall.title.trim()) || 'Choose an option.';
  return {
    request: {
      key,
      questions: [{ id: 'q1', prompt: boundedText(title, 2000), kind: 'single', options }],
    },
    respond(answers) {
      const [answer] = answers;
      if (
        answers.length !== 1 ||
        answer?.questionId !== 'q1' ||
        answer.optionIds?.length !== 1 ||
        answer.text ||
        answer.attachments?.length
      )
        return null;
      const optionId = values.get(answer.optionIds[0] ?? '');
      return optionId === undefined ? null : { outcome: { outcome: 'selected', optionId } };
    },
  };
}

const ACTIVITY_UPDATES: ReadonlySet<unknown> = new Set([
  'agent_message',
  'agent_message_chunk',
  'agent_thought',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'tool_call_content_chunk',
  'terminal_output_chunk',
  'terminal_update',
  'plan',
  'plan_update',
  'plan_removed',
  'compaction_update',
  'compaction_summary_chunk',
]);

export function isAntigravityPromptProgress(update: unknown): boolean {
  return ACTIVITY_UPDATES.has(unknownRecord(update)?.sessionUpdate);
}

export function antigravityPromptWatchdog(onTimeout: () => void, timeoutMs = 15 * 60_000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let paused = 0;
  let ended = false;
  const touch = () => {
    if (ended || paused > 0) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      ended = true;
      onTimeout();
    }, timeoutMs);
    timer.unref();
  };
  touch();
  return {
    touch,
    pause() {
      paused += 1;
      clearTimeout(timer);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        paused -= 1;
        touch();
      };
    },
    close() {
      ended = true;
      clearTimeout(timer);
    },
  };
}

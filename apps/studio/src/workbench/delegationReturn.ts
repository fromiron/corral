export interface DelegationReturn {
  runId: string;
  taskId: string;
  offset: number;
  message: string | undefined;
}

const returns = new Map<string, DelegationReturn>();

export function captureDelegationReturn(
  runId: string,
  taskId: string,
  source: HTMLElement,
  message: string | undefined,
): DelegationReturn {
  const timeline = source.closest('[data-testid="chat-timeline"]');
  const row = source.closest('[data-chat-part]');
  const offset =
    timeline && row ? row.getBoundingClientRect().top - timeline.getBoundingClientRect().top : 0;
  return { runId, taskId, offset, message };
}

export function rememberDelegationReturn(sessionId: string, target: DelegationReturn) {
  returns.set(sessionId, target);
}

export function readDelegationReturn(sessionId: string) {
  return returns.get(sessionId);
}

export function forgetDelegationReturn(sessionId: string, target: DelegationReturn) {
  if (returns.get(sessionId) === target) returns.delete(sessionId);
}

export interface DelegationReturn {
  runId: string;
  taskId: string;
  offset: number;
}

const returns = new Map<string, DelegationReturn>();

export function captureDelegationReturn(
  runId: string,
  taskId: string,
  source: HTMLElement,
): DelegationReturn {
  const timeline = source.closest('[data-testid="chat-timeline"]');
  const row = source.closest('[data-chat-part]');
  const offset =
    timeline && row ? row.getBoundingClientRect().top - timeline.getBoundingClientRect().top : 0;
  return { runId, taskId, offset };
}

export function rememberDelegationReturn(sessionId: string, target: DelegationReturn) {
  returns.set(sessionId, target);
}

export function readDelegationReturn(sessionId: string) {
  return returns.get(sessionId);
}

export function forgetDelegationReturn(sessionId: string, runId: string, taskId: string) {
  const saved = returns.get(sessionId);
  if (saved?.runId === runId && saved.taskId === taskId) returns.delete(sessionId);
}

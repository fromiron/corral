import { ApiError } from '@corral/client';
import type { GitCloneFailure } from '@corral/contracts';

export async function projectRequest<T>(path: string, body?: unknown): Promise<T> {
  const headers = new Headers({ accept: 'application/json' });
  if (body !== undefined) {
    const session = await fetch('/api/v1/session', { credentials: 'same-origin' });
    if (!session.ok && session.status !== 401)
      throw new ApiError(session.status, 'UNKNOWN', session.statusText);
    const csrfToken = session.ok ? (await session.json()).csrfToken : undefined;
    if (typeof csrfToken !== 'string')
      throw new ApiError(401, 'SESSION_INVALID', 'SESSION_INVALID');
    headers.set('x-corral-csrf', csrfToken);
    headers.set('content-type', 'application/json');
  }
  const response = await fetch(`/api/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    credentials: 'same-origin',
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new ApiError(
      response.status,
      data.error?.code ?? 'UNKNOWN',
      data.error?.message ?? response.statusText,
      typeof data.error?.reason === 'string' ? { reason: data.error.reason } : {},
    );
  return data as T;
}
export interface ProjectMaterial {
  id: string;
  projectId: string;
  kind: 'instructions' | 'memory';
  name: string;
  revision: number;
  text: string;
}
export interface CloneOperation {
  id: string;
  commandId: string;
  destination: string;
  state: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
  progress: string;
  error?: GitCloneFailure;
  cleanupConfirmed: boolean;
  partialDirectory: boolean;
}

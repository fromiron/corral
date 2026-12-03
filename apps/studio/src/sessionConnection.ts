import { currentMessages } from './locale.tsx';

export const SESSION_MISSING = 'corral:session-missing';

/** Share authentication loss across service clients without discarding their drafts. */
export const sessionFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init).catch((failure: unknown) => {
    if (failure instanceof DOMException && failure.name === 'AbortError') throw failure;
    throw new ServerUnreachable();
  });
  if (response.status === 401) window.dispatchEvent(new Event(SESSION_MISSING));
  return response;
};

export class ServerUnreachable extends Error {
  constructor() {
    super(currentMessages().Studio.connectionFailed);
    this.name = 'ServerUnreachable';
  }
}

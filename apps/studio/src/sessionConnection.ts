import { useSyncExternalStore } from 'react';
import { currentMessages } from './locale.tsx';

export const SESSION_MISSING = 'corral:session-missing';

let missing = false;

/** Share authentication loss across service clients without discarding their drafts. */
export const sessionFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init).catch((failure: unknown) => {
    if (failure instanceof DOMException) {
      if (failure.name === 'AbortError') throw failure;
      if (failure.name === 'TimeoutError')
        throw new DOMException(currentMessages().Studio.responseTimeout, 'TimeoutError');
    }
    throw new ServerUnreachable();
  });
  if (response.status === 401) {
    missing = true;
    window.dispatchEvent(new Event(SESSION_MISSING));
  }
  return response;
};

const watchMissing = (changed: () => void) => {
  const expired = () => {
    missing = true;
    changed();
  };
  window.addEventListener(SESSION_MISSING, expired);
  return () => window.removeEventListener(SESSION_MISSING, expired);
};

export function useSessionMissing() {
  return useSyncExternalStore(watchMissing, () => missing);
}

export class ServerUnreachable extends Error {
  constructor() {
    super(currentMessages().Studio.connectionFailed);
    this.name = 'ServerUnreachable';
  }
}

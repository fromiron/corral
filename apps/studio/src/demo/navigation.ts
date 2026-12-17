import { Identifier } from '@corral/contracts';
import { workHref } from '../workbench/navigation.ts';

const ORIGIN = 'corral:demo-origin';
const RETURN = 'corral:demo-return';

function save(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {}
}

function take(key: string) {
  try {
    const value = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    return value;
  } catch {
    return null;
  }
}

export function rememberDemoOrigin() {
  const { pathname, search } = window.location;
  if (pathname.startsWith('/sessions/')) save(ORIGIN, pathname + search);
}

export function demoExit() {
  const origin = workHref(take(ORIGIN));
  const sessionId = origin && /^\/sessions\/([^/?#]+)(?:\?|$)/.exec(origin)?.[1];
  return () => {
    if (origin && sessionId && Identifier.safeParse(sessionId).success) {
      save(RETURN, sessionId);
      window.location.replace(origin);
    } else window.location.replace('/');
  };
}

export function takeDemoReturn() {
  return take(RETURN);
}

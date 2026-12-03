import type { CorralRepository, WorkSession } from '@corral/core';
import { enMessages, koMessages } from '@corral/react';
import { currentMessages } from '../locale.tsx';

const DEFAULTS = new Set([enMessages.Sessions.new, koMessages.Sessions.new]);

/** An unnamed conversation's stored default title, said in the language chosen now. */
function shown<T extends WorkSession>(session: T): T {
  return session.autoTitle && DEFAULTS.has(session.title)
    ? { ...session, title: currentMessages().Sessions.new }
    : session;
}

export function showDefaultTitles<R extends Pick<CorralRepository, 'listSessions' | 'getSession'>>(
  repository: R,
): R {
  const list = repository.listSessions.bind(repository);
  const get = repository.getSession.bind(repository);
  repository.listSessions = async (projectId) => (await list(projectId)).map(shown);
  repository.getSession = async (sessionId) => {
    const session = await get(sessionId);
    return session && shown(session);
  };
  return repository;
}

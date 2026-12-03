import type { CorralRepository, WorkSession } from '@corral/core';
import { enMessages, koMessages } from '@corral/react';
import { currentMessages } from '../locale.tsx';

const DEFAULTS = new Set([enMessages.Sessions.new, koMessages.Sessions.new]);

function inChosenLanguage<T extends WorkSession>(session: T): T {
  return session.autoTitle && DEFAULTS.has(session.title)
    ? { ...session, title: currentMessages().Sessions.new }
    : session;
}

export function showDefaultTitles<R extends Pick<CorralRepository, 'listSessions' | 'getSession'>>(
  repository: R,
): R {
  const list = repository.listSessions.bind(repository);
  const get = repository.getSession.bind(repository);
  repository.listSessions = async (projectId) => (await list(projectId)).map(inChosenLanguage);
  repository.getSession = async (sessionId) => {
    const session = await get(sessionId);
    return session && inChosenLanguage(session);
  };
  return repository;
}

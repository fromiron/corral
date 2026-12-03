// @vitest-environment jsdom
import type { WorkSession } from '@corral/core';
import { enMessages, koMessages } from '@corral/react';
import { afterEach, expect, it } from 'vitest';
import { showDefaultTitles } from './defaultTitle.ts';

afterEach(() => localStorage.clear());

const session = (title: string, autoTitle: boolean) =>
  ({ sessionId: `s_${title}`, title, autoTitle }) as WorkSession;

it('shows an unnamed conversation’s default title in the language chosen now', async () => {
  localStorage.setItem('corral:locale', 'ko');
  const repository = showDefaultTitles({
    listSessions: async (_projectId: string) => [
      session(enMessages.Sessions.new, true),
      // Named, or a sub-session that has its own name while it waits for a request.
      session(enMessages.Sessions.new, false),
      session('Fix the build', true),
    ],
    getSession: async (_sessionId: string) => session(enMessages.Sessions.new, true),
  });
  expect((await repository.listSessions('p')).map((s) => s.title)).toEqual([
    koMessages.Sessions.new,
    enMessages.Sessions.new,
    'Fix the build',
  ]);
  expect((await repository.getSession('s'))?.title).toBe(koMessages.Sessions.new);
  localStorage.setItem('corral:locale', 'en');
  expect((await repository.listSessions('p'))[0]?.title).toBe(enMessages.Sessions.new);
});

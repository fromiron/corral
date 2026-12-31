import type { MeetingBotsClient } from '@corral/client';
import { type Clock, MeetingBotBook } from '@corral/contracts';
import {
  createKeyValueCorralRepository,
  type KeyValueStore,
  MeetingBots,
  MeetingDecisionsService,
  MeetingService,
} from '@corral/core';
import { createRunSessions } from '../runSessions.ts';
import { createDemoRuntime } from '../runtime.ts';
import type { StudioServices } from '../services.tsx';
import { showDefaultTitles } from '../workbench/defaultTitle.ts';
import { createBrowserPromptStash } from '../workbench/promptStash.ts';
import { createDemoAutomation } from './automation-client.ts';
import { demoExit } from './navigation.ts';
import { createDemoWorkspaces } from './workspaces-client.ts';

const systemClock: Clock = {
  nowIso: () => new Date().toISOString(),
  monotonicMs: () => performance.now(),
};

function browserStore(memoryOnly: boolean): { store: KeyValueStore; persistent: boolean } {
  if (!memoryOnly) {
    try {
      const store = window.localStorage;
      const probe = 'corral:probe';
      store.setItem(probe, '1');
      store.removeItem(probe);
      return { store, persistent: true };
    } catch {}
  }
  const memory = new Map<string, string>();
  return {
    persistent: false,
    store: {
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => void memory.set(key, value),
      removeItem: (key) => void memory.delete(key),
    },
  };
}

const MEETING_BOTS_KEY = 'corral:meeting-bots:v1';

function browserMeetingBots(store: KeyValueStore): MeetingBotsClient {
  const books = new MeetingBots(
    {
      read: () => {
        const saved = store.getItem(MEETING_BOTS_KEY);
        return saved ? MeetingBotBook.parse(JSON.parse(saved)) : { bots: [], teams: [] };
      },
      write: (book) => store.setItem(MEETING_BOTS_KEY, JSON.stringify(book)),
    },
    systemClock,
  );
  return {
    list: async () => books.list(),
    saveBot: async (id, request) => books.saveBot(id, request),
    removeBot: async (id, request) => books.removeBot(id, request),
    saveTeam: async (id, request) => books.saveTeam(id, request),
    removeTeam: async (id, request) => books.removeTeam(id, request),
  };
}

export function createBrowserServices({
  demo,
  hosted,
}: {
  demo: boolean;
  hosted: boolean;
}): StudioServices {
  const { store, persistent } = browserStore(demo);
  const repository = showDefaultTitles(
    createKeyValueCorralRepository(store, {
      clock: systemClock,
    }),
  );
  const { transport, workspace, readHistory } = createDemoRuntime(repository);
  const runs = createRunSessions(transport);
  const meetings = new MeetingService({
    random: Math.random,
    repository,
    transport,
    clock: systemClock,
    newRoundId: () => `round_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`,
  });
  const { workspaces, sessionReads } = createDemoWorkspaces(
    workspace,
    repository,
    transport,
    systemClock,
    (id) => meetings.collaborationStatus(id),
  );
  const meetingDecisions = new MeetingDecisionsService({
    repository,
    clock: systemClock,
    newDecisionId: () => `decision_${crypto.randomUUID().replaceAll('-', '')}`,
  });
  return {
    mode: 'browser',
    ...(hosted ? { leaveDemo: demoExit() } : {}),
    terminals: null,
    sessionDeletion: null,
    persistent,
    sessionMissing: false,
    models: null,
    harnesses: null,
    live: false,
    repository: { ...repository, ...sessionReads },
    promptStash: createBrowserPromptStash(persistent ? 'browser' : 'demo'),
    transport,
    readHistory,
    runFor: runs.runFor,
    sessionFor: runs.sessionFor,
    retainRun: runs.retainRun,
    liveRun: runs.liveRun,
    watchRuns: runs.watchRuns,
    disposeRuns: runs.dispose,
    runModes: {},
    saveRunMode: async () => {},
    workspaces,
    automation: createDemoAutomation(),
    meetings: {
      view: (id) => meetings.view(id),
      send: (id, request) => meetings.send(id, request),
      stop: (id, roundId) => meetings.stop(id, roundId),
      sendQueued: (id) => meetings.sendQueued(id),
      dropQueued: (id) => meetings.dropQueued(id),
      editQueued: (id, request) => meetings.editQueued(id, request),
      adopt: (id, request) => meetingDecisions.adopt(id, request),
      withdraw: (id, request) => meetingDecisions.withdraw(id, request),
    },
    meetingBots: browserMeetingBots(store),
  };
}

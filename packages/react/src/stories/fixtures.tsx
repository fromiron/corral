import type { Receipt } from '@corral/contracts';
import { builtinPlaybooks, emptyProjection, type RunProjection } from '@corral/core';
import { createStore } from 'zustand/vanilla';
import type { RunSessionState, RunSessionStore } from '../run/session.ts';

export function sessionStore(state: Partial<RunSessionState> = {}): RunSessionStore {
  const noop = async () => {};
  return createStore<RunSessionState>(() => ({
    runId: null,
    snapshot: null,
    snapshotError: null,
    projection: null,
    initialLoadSeq: undefined,
    events: [],
    streams: {},
    artifactTexts: {},
    outputText: null,
    startError: null,
    streamError: null,
    commandError: null,
    unconfirmedCommands: {},
    commandTypes: {},
    missingRunId: null,
    pendingCommandIds: [],
    receipts: {},
    start: noop,
    open: noop,
    loadArtifact: noop,
    resolveApproval: async () => ({}) as Receipt,
    respondToSecret: async () => ({}) as Receipt,
    steer: async () => ({}) as Receipt,
    sendCommand: async () => ({}) as Receipt,
    retryCommand: async () => ({}) as Receipt,
    refreshReceipt: noop,
    dispose: () => {},
    ...state,
  }));
}

export function projectionWith(change: Partial<RunProjection>): RunProjection {
  return { ...emptyProjection('run_story'), status: 'running', ...change };
}

export function parallelInvestigation() {
  const book = builtinPlaybooks().find((book) => book.id === 'investigate');
  if (!book) throw new Error('Missing investigation playbook');
  return {
    brief: 'Investigate two cases separately and summarize the findings.',
    choice: { modelProfile: 'model-a' },
    mode: 'mock' as const,
    playbook: { kind: 'draft' as const, content: { ...book.content, parallelInvestigation: true } },
  };
}

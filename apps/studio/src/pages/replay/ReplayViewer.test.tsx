// @vitest-environment jsdom
import {
  Coordinator,
  exportRunArchive,
  InMemoryRunStore,
  InProcessTransport,
  openRunArchive,
  publicRunAt,
  waitForProjection,
} from '@corral/core';
import { FakeClock, ScriptedAgentAdapter, SequentialIdFactory } from '@corral/testkit';
import { act, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { sampleReplay } from '../../demo/sampleReplay.ts';
import { ReplayViewer } from './ReplayViewer.tsx';

// docs/specs/features/demo-release.md 공개 실행 기록: a file opened without a server.

vi.mock('../../services.tsx', () => ({
  useServices: () => {
    throw new Error('the replay view never reaches the server');
  },
}));

const t = messages.ReplayArchive;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function show(sample: boolean) {
  if (sample) await sampleReplay();
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <Suspense fallback={null}>
          <ReplayViewer sample={sample} />
        </Suspense>
      </IntlProvider>,
    ),
  );
}

const button = (name: string) =>
  [...container.querySelectorAll('button')].find(
    (each) => each.textContent === name || each.getAttribute('aria-label') === name,
  );

async function press(name: string, times = 1) {
  for (let i = 0; i < times; i++) {
    const target = button(name);
    if (!target) throw new Error(`no button ${name}`);
    await act(async () => target.click());
  }
}

async function choose(text: string, name = 'run.json') {
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('no file input');
  const file = new File([text], name, { type: 'application/json' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  for (let i = 0; i < 20; i++) await act(async () => Promise.resolve());
}

const position = () => container.querySelector('[data-testid="replay-position"]')?.textContent;
const eventLine = () => container.querySelector('[data-testid="replay-event"]')?.textContent;

describe('the recorded sample', () => {
  it('is a public archive this build opens and steps through', async () => {
    const archive = openRunArchive(await sampleReplay());
    if (archive.visibility !== 'public') throw new Error('sample must be public');
    expect(archive.events[0]).toMatchObject({
      type: 'run.started',
      payload: { permissionMode: 'auto', permissionModeSource: 'builtin' },
    });
    expect(archive.meetingDecision).toBeTruthy();
    expect(archive.proofBrief).toBeTruthy();
    expect(archive.artifacts?.some((artifact) => artifact.body === 'redacted')).toBe(true);
    const final = publicRunAt(archive, archive.events.length);
    expect(Object.values(final.executions).map((execution) => execution.purpose)).toEqual(['main']);
    expect(archive.events[0]).toMatchObject({
      payload: { playbook: { id: expect.any(String), hash: expect.any(String) } },
    });
    expect(JSON.stringify(archive)).not.toMatch(/\/home\/|\/Users\/|sk-[A-Za-z0-9]/);
  });

  it('says it is a scripted sample, not a live run', async () => {
    await show(true);
    expect(container.textContent).toContain(t.sampleBadge);
    expect(container.textContent).toContain(t.sampleNote);
  });

  it('moves through the record, showing what was known at each point', async () => {
    const archive = openRunArchive(await sampleReplay());
    const total = archive.events.length;
    await show(true);
    expect(position()).toBe(`Event ${total} of ${total}`);
    const results = () => container.querySelectorAll('[data-testid="replay-result"]').length;
    expect(results()).toBeGreaterThan(0);
    expect(container.textContent).toContain(t.body.redacted);
    await press(t.previous, total - 1);
    expect(position()).toBe(`Event 1 of ${total}`);
    expect(eventLine()).toBe(messages.Events.runStartedMock);
    expect(container.textContent).not.toContain('run.started');
    expect(results()).toBe(0);
    expect(button(t.previous)?.disabled).toBe(true);
    await press(t.next);
    expect(position()).toBe(`Event 2 of ${total}`);
  });

  it('shows the meeting decision it came from and the Proof Brief it carries', async () => {
    await show(true);
    const meeting = container.querySelector('[data-testid="replay-meeting"]');
    expect(meeting?.textContent).toContain(t.meeting);
    const proof = container.querySelector('[data-testid="replay-proof"]');
    expect(proof?.textContent).toContain(t.proof);
  });
});

describe('opening a file', () => {
  it('opens an exported public archive in place of the sample', async () => {
    const store = new InMemoryRunStore();
    const clock = new FakeClock();
    const transport = new InProcessTransport(
      new Coordinator({
        store,
        clock,
        timers: clock,
        ids: new SequentialIdFactory(),
        agents: new ScriptedAgentAdapter({ turns: 1 }),
      }),
    );
    const { runId } = await transport.startRun({
      schemaVersion: '0.1',
      commandId: 'start_export',
      brief: 'Write a short note.',
      choice: { modelProfile: 'model-a' },
      mode: 'mock',
      permissionMode: 'auto',
    });
    if (!runId) throw new Error('export run did not start');
    await waitForProjection(transport, runId, (run) => run.status === 'succeeded');
    const archive = exportRunArchive(store, runId);
    expect(archive.events[0]).toMatchObject({
      type: 'run.started',
      payload: { permissionMode: 'auto', permissionModeSource: 'request' },
    });
    await show(true);
    await choose(JSON.stringify(archive), 'exported.json');
    expect(position()).toBe(`Event ${archive.events.length} of ${archive.events.length}`);
    expect(container.textContent).toContain('exported.json');
    expect(container.textContent).not.toContain(t.sampleBadge);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('distinguishes a cleared result from one redacted for sharing', async () => {
    const archive = openRunArchive(await sampleReplay());
    if (archive.visibility !== 'public') throw new Error('Missing public replay');
    const final = archive.events.at(-1);
    const artifact = archive.artifacts?.[0];
    if (!final || !artifact) throw new Error('Missing recorded result');
    const released = {
      ...final,
      eventId: 'evt_released',
      runSeq: final.runSeq + 1,
      type: 'artifact.content_released',
      payload: { artifactVersionIds: [artifact.id], reason: 'run_settled' },
    };
    await show(false);
    await choose(
      JSON.stringify({
        ...archive,
        events: [...archive.events, released],
        lastSeq: released.runSeq,
        artifacts: [{ ...artifact, body: 'cleared' }],
      }),
    );
    expect(container.textContent).toContain(t.body.cleared);
    expect(container.textContent).not.toContain(t.body.redacted);
    await press(t.previous);
    expect(container.textContent).toContain(t.body.redacted);
    expect(container.textContent).not.toContain(t.body.cleared);
  });

  it('refuses a newer format version by name', async () => {
    const archive = (await sampleReplay()) as Record<string, unknown>;
    await show(false);
    await choose(JSON.stringify({ ...archive, formatVersion: 2 }));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      t.errors.unsupportedVersion.replace('{version}', '2'),
    );
    expect(position()).toBeUndefined();
  });

  it('refuses a private record and a file that is not a replay', async () => {
    await show(false);
    await choose(
      JSON.stringify({ format: 'corral-history', formatVersion: 3, visibility: 'private' }),
    );
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(t.errors.private);
    await choose('not json');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(t.errors.invalid);
  });
});

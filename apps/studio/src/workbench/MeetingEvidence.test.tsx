// @vitest-environment jsdom
import { TEXT_ATTACHMENT_MAX_BYTES, type TextAttachment } from '@corral/contracts';
import { createTextAttachment, emptyProjection } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ services: {} as Record<string, unknown> }));
vi.mock('../services.tsx', () => ({ useServices: () => fixture.services }));
vi.mock('use-intl', () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ relativeTime: () => 'an hour ago' }),
  useNow: () => new Date(),
}));
vi.mock('@corral/react/components', () => ({
  Button: ({ children, variant: _v, size: _s, leadingIcon: _i, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
}));
const { MeetingEvidencePicker } = await import('./MeetingEvidence.tsx');
const body = 'Only this chosen result.';
const digest = createTextAttachment('result.txt', 'text/plain', body);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

const version = (artifactVersionId: string, name: string, byteLength = digest.bytes) => ({
  artifactVersionId,
  name,
  version: 1,
  byteLength,
  contentHash: digest.sha256,
  submitted: true,
});

async function mount(read = async (): Promise<string | null> => body) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const transport = {
    listRuns: vi.fn(async () => [
      { runId: 'chosen_run', sessionId: 'work_1', projectId: null, startedAt: '2026-12-06' },
      { runId: 'answer_run', sessionId: 'meeting_1', projectId: null, startedAt: '2026-12-06' },
      { runId: 'foreign_run', sessionId: 'work_other', projectId: 'other', startedAt: 'today' },
    ]),
    getSnapshot: vi.fn(async () => ({
      projection: {
        ...emptyProjection('chosen_run'),
        artifacts: {
          chosen_version: version('chosen_version', 'Answer'),
          large_version: version('large_version', 'Log', TEXT_ATTACHMENT_MAX_BYTES + 1),
        },
      },
    })),
    getArtifactText: vi.fn(read),
  };
  fixture.services = {
    transport,
    repository: {
      listSessions: vi.fn(async () => [
        {
          sessionId: 'work_1',
          title: 'Login fix',
          objective: 'Make sign-in work',
          entries: [{ runId: 'chosen_run', text: 'Fix the redirect after sign-in' }],
        },
        { sessionId: 'meeting_1', title: 'Design review', objective: '', entries: [], meeting: {} },
      ]),
    },
  };
  const onChange = vi.fn();
  const onLoading = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  let mounted = true;
  const unmount = async () => {
    if (mounted) await act(async () => root.unmount());
    mounted = false;
    container.remove();
  };
  cleanups.push(unmount);
  const render = (value: TextAttachment[] = []) =>
    act(async () =>
      root.render(
        <MeetingEvidencePicker
          projectId="project"
          value={value}
          onChange={onChange}
          onLoading={onLoading}
          disabled={false}
        />,
      ),
    );
  await render();
  const button = (prefix: string) =>
    [...container.querySelectorAll('button')].find((item) => item.textContent?.startsWith(prefix));
  const click = async (prefix: string) =>
    act(async () => {
      const found = button(prefix);
      if (!found) throw new Error(`Missing button: ${prefix}`);
      found.click();
    });
  return { transport, onChange, onLoading, container, render, unmount, click, button };
}

it('opens on the project work runs by name and request, then captures only the chosen version', async () => {
  const f = await mount();
  expect(f.transport.listRuns).toHaveBeenCalledOnce();
  const runs = f.container.querySelector('ul[aria-label="evidenceRuns"]');
  expect(runs?.querySelectorAll('li')).toHaveLength(1);
  expect(runs?.textContent).toContain('Login fix');
  expect(runs?.textContent).toContain('Fix the redirect after sign-in');
  expect(runs?.textContent).not.toContain('chosen_run');
  expect(f.container.textContent).not.toContain('Design review');
  expect(f.transport.getSnapshot).not.toHaveBeenCalled();
  await f.click('Login fix');
  expect(f.transport.getSnapshot).toHaveBeenCalledExactlyOnceWith('chosen_run');
  expect(f.transport.getArtifactText).toHaveBeenCalledExactlyOnceWith(
    'chosen_run',
    'chosen_version',
  );
  expect(f.button('Answer v1')?.textContent).toContain(body);
  expect(f.button('Log v1')?.disabled).toBe(true);
  expect(f.button('Log v1')?.textContent).toContain('evidenceTooLarge');
  await f.click('Answer v1');
  expect(f.transport.getArtifactText).toHaveBeenCalledTimes(2);
  expect(f.onChange).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({
      text: `Run: chosen_run\nArtifact version: chosen_version\n\n${body}`,
    }),
  ]);
});

it('goes back to the run list, and a late preview of the run left cannot reappear', async () => {
  let finish!: (text: string) => void;
  const f = await mount(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  await f.click('Login fix');
  expect(f.button('Answer v1')?.textContent).toContain('evidencePreviewLoading');
  await f.click('evidenceBack');
  await act(async () => finish(body));
  expect(f.container.querySelector('ul[aria-label="evidenceRuns"]')).not.toBeNull();
  await f.click('Login fix');
  expect(f.button('Answer v1')?.textContent).toContain('evidencePreviewLoading');
  expect(f.container.textContent).not.toContain(body);
});

it('a missing result preserves selected evidence and exposes an error', async () => {
  const f = await mount(async () => null);
  const existing = createTextAttachment('keep.txt', 'text/plain', 'Kept.');
  await f.render([existing]);
  await f.click('Login fix');
  expect(f.button('Answer v1')?.textContent).toContain('evidencePreviewUnavailable');
  await f.click('Answer v1');
  expect(f.onChange).not.toHaveBeenCalled();
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe('evidenceFailed');
});

it('a late capture after leaving the meeting cannot change another draft', async () => {
  let finish!: (text: string) => void;
  const pending = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const f = await mount(() => pending);
  await f.click('Login fix');
  await f.click('Answer v1');
  await f.unmount();
  await act(async () => finish(body));
  expect(f.onChange).not.toHaveBeenCalled();
});

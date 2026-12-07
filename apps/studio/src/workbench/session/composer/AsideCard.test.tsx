// @vitest-environment jsdom
import type { TextAttachment } from '@corral/contracts';
import { emptyProjection } from '@corral/core';
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { type Aside, AsideCard, useAside } from './AsideCard.tsx';

const transport = vi.hoisted(() => ({
  startExplain: vi.fn(),
  getSnapshot: vi.fn(),
  subscribe: vi.fn(),
  getConversationTurn: vi.fn(),
  getArtifactText: vi.fn(),
}));
vi.mock('../../../services.tsx', () => ({
  useServices: () => ({ mode: 'server', transport }),
}));
vi.mock('use-intl', () => ({
  useTranslations: () => (key: string) => key,
  useFormatter: () => ({ dateTime: () => '', number: (value: number) => String(value) }),
  useLocale: () => 'en',
}));
afterEach(() => vi.unstubAllGlobals());

it('answers read-only and cites only what the person chose, as a reply of the aside run', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const projection = emptyProjection('aside-run');
  projection.status = 'succeeded';
  projection.executions = {
    exec: { modelCallIds: ['call-1'] },
  } as unknown as typeof projection.executions;
  transport.startExplain.mockResolvedValue({ runId: 'aside-run' });
  transport.getSnapshot.mockResolvedValue({ projection, seq: 1 });
  transport.getConversationTurn.mockResolvedValue({ answer: 'First part. Second part.' });
  const cited: TextAttachment[] = [];
  let aside: Aside | null = null;
  function Harness() {
    const input = useRef<HTMLTextAreaElement>(null);
    aside = useAside({
      sessionId: 'session',
      modelProfile: 'shared',
      mode: 'live',
      basis: () => ({ turns: 2, throughRun: 2 }),
    });
    return (
      <>
        <AsideCard
          aside={aside}
          modelLabel="Model A"
          inputRef={input}
          onCite={(attachment) => {
            cited.push(attachment);
            return true;
          }}
        />
        <textarea ref={input} />
      </>
    );
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => (aside as unknown as Aside).open('요약해 주세요'));
    expect(transport.startExplain).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session', question: '요약해 주세요', aside: true }),
    );
    expect(transport.startExplain.mock.calls[0]?.[0]).not.toHaveProperty('startFrom');
    expect(container.textContent).toContain('readOnly · Model A');
    const body = container.querySelector<HTMLElement>('[data-run-id="aside-run"]');
    expect(body?.dataset.modelCallId).toBe('call-1');
    expect(cited).toHaveLength(0);
    const citeButton = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'cite',
    );
    await act(async () => citeButton?.click());
    expect(cited[0]?.text).toBe('First part. Second part.');
    expect(cited[0]?.provenance).toMatchObject({
      kind: 'reply',
      runId: 'aside-run',
      modelCallId: 'call-1',
      start: 0,
      end: 24,
    });
    const walker = document.createTreeWalker(body as HTMLElement, NodeFilter.SHOW_TEXT);
    const text = walker.nextNode() as Text;
    const range = document.createRange();
    range.setStart(text, text.data.indexOf('Second'));
    range.setEnd(text, text.data.indexOf('Second') + 'Second part'.length);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    await act(async () => citeButton?.click());
    expect(cited[1]?.text).toBe('Second part');
    expect(cited[1]?.provenance).toMatchObject({ kind: 'reply', runId: 'aside-run' });
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

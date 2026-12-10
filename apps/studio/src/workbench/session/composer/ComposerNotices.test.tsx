// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('use-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, search: _s, resetScroll: _r, ...props }: any) => <a href={to} {...props} />,
}));
vi.mock('../../navigation.ts', () => ({
  useSettingsNavigation: () => ({ link: () => ({ to: '/settings/models', resetScroll: false }) }),
}));
vi.mock('../../TerminalWriterNotice.tsx', () => ({ TerminalWriterNotice: () => null }));
vi.mock('../../browser/NoteChips.tsx', () => ({ NoteChips: () => null }));
vi.mock('./ComposerAttachments.tsx', () => ({ ComposerAttachments: () => null }));
vi.mock('../../context/SourceAttachments.tsx', () => ({ SourceAttachments: () => null }));
vi.mock('../../RefusalHelp.tsx', () => ({ RefusalHelp: () => null }));

const { ComposerNotices } = await import('./ComposerNotices.tsx');

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

it('opens the simulation demo in this window, not a new one', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  const draft = {
    skill: undefined,
    setSkill: () => {},
    text: '',
    attachmentEpoch: 0,
    images: [],
    setImages: () => {},
    setImagesBusy: () => {},
    attachments: [],
    setAttachments: () => {},
    setAttachmentsBusy: () => {},
    attachmentsBusy: false,
    imagesBusy: false,
    references: [],
  } as never;
  await act(async () =>
    root.render(
      <ComposerNotices
        sessionId="session_1"
        intent="next"
        blocked={null}
        onChooseIntent={() => {}}
        notReady={[]}
        autoBlockedModel="model-a"
        missingTeam={false}
        refusal={null}
        onRetry={() => {}}
        missingChipCount={0}
        chips={[]}
        missing={new Set()}
        onRemoveChip={() => {}}
        draft={draft}
        imageFiles={{ current: null }}
        textFiles={{ current: null }}
        intake={{ current: null }}
        dropping={false}
        busy={false}
        destinationId="destination"
        destination=""
      />,
    ),
  );
  const demo = [...container.querySelectorAll('a')].find((a) => a.textContent === 'tryDemo');
  expect(demo?.getAttribute('href')).toBe('/demo');
  expect(demo?.hasAttribute('target')).toBe(false);
});

// @vitest-environment jsdom
import type { CorralSummary } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'use-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../../../../packages/react/src/messages/en.json' with { type: 'json' };
import { TeamChoice } from './ComposerTools.tsx';

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => ({ state: { location: { href: '/sessions/session' } } }),
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

const corral = (corralId: string, name: string) =>
  ({ corralId, projectId: 'project', name, definitionRevision: 1 }) as CorralSummary;

async function menuRows(corrals: CorralSummary[]) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <TeamChoice
          projectId="project"
          team={null}
          teamMode="none"
          corrals={corrals}
          isAuto={false}
          policyChosen={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onTeamMode={() => {}}
          onTeam={() => {}}
        />
      </IntlProvider>,
    ),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  return [
    ...document.querySelectorAll('[role="listbox"] :is([role="separator"], [data-value])'),
  ].map((row) => row.getAttribute('data-value') ?? '—');
}

it('keeps the two built-in choices together and sets the library link apart', async () => {
  expect(await menuRows([])).toEqual(['none', 'auto', '—', 'manage']);
});

it('groups saved teams between the built-in choices and the library link', async () => {
  expect(
    await menuRows([corral('corral_review', 'Review team'), corral('corral_build', 'Build team')]),
  ).toEqual(['none', 'auto', '—', 'corral:corral_review', 'corral:corral_build', '—', 'manage']);
});

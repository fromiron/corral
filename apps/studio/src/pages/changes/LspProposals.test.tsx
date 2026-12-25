// @vitest-environment jsdom
import type { LspProposalSummary } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LspProposals } from './LspProposals.tsx';

vi.mock('use-intl', () => {
  const namespaces = new Map<string, (key: string) => string>();
  return {
    useTranslations: (namespace: string) => {
      const known = namespaces.get(namespace) ?? ((key: string) => `${namespace}.${key}`);
      namespaces.set(namespace, known);
      return known;
    },
  };
});
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mount(items: LspProposalSummary[], api: object = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <LspProposals
        api={{
          lspProposals: async () => items,
          lspProposal: vi.fn(),
          applyLspProposal: vi.fn(),
          dismissLspProposal: vi.fn(),
          ...api,
        }}
        sessionId="session"
        version={0}
        onApplied={() => {}}
        renderFile={() => null}
      />,
    ),
  );
  await act(async () => {});
  return container;
}

it('is not there at all while nothing is proposed', async () => {
  const container = await mount([]);
  expect(container.querySelector('section')).toBeNull();
  expect(container.textContent).toBe('');
});

it('lists the proposals once there are some', async () => {
  const container = await mount([
    {
      proposalId: 'proposal_1',
      title: 'Rename to renamed',
      state: 'pending',
      files: [{ path: 'main.ts' }],
    } as unknown as LspProposalSummary,
  ]);
  const row = container.querySelector('[data-evidence="proposals"] button');
  expect(row?.textContent).toContain('ReviewEvidence.proposalsWaiting');
  await act(async () => (row as HTMLButtonElement).click());
  expect(container.querySelector('section')?.getAttribute('aria-label')).toBe(
    'LspProposals.heading',
  );
  expect(container.textContent).toContain('LspProposals.review');
  expect(container.textContent).toContain('LspProposals.states.pending');
});

it('works on Dismiss alone while a proposal is dismissed, and holds Apply', async () => {
  const proposal = {
    proposalId: 'proposal_1',
    title: 'Rename to renamed',
    state: 'pending',
    hash: 'hash',
    files: [{ path: 'main.ts' }],
    outcomes: [],
  } as unknown as LspProposalSummary;
  const container = await mount([proposal], {
    lspProposal: async () => proposal,
    dismissLspProposal: () => new Promise(() => {}),
  });
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((item) => item.textContent?.includes(name));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-evidence="proposals"] button')?.click(),
  );
  await act(async () => button('LspProposals.review')?.click());
  await act(async () => button('LspProposals.dismiss')?.click());
  expect(button('LspProposals.dismiss')?.getAttribute('aria-busy')).toBe('true');
  expect(button('LspProposals.apply')?.getAttribute('aria-busy')).toBeNull();
  expect(button('LspProposals.apply')?.disabled).toBe(true);
});

// @vitest-environment jsdom
import type { MeetingView } from '@corral/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

const services = vi.hoisted(() => ({ mode: 'server', live: true }));
vi.mock('../services.tsx', () => ({ useServices: () => services }));
vi.mock('use-intl', () => ({
  useTranslations: () => (key: string, values?: { name?: string; variant?: string }) =>
    values?.name ? `${key}:${values.name}` : `${key}${values?.variant ?? ''}`,
}));
vi.mock('./useModels.ts', () => ({
  useModelProfiles: () => [
    { profileId: 'model-a', label: 'OpenAI · Test A' },
    { profileId: 'model-b', label: 'OpenAI · Test B' },
    {
      profileId: 'luna',
      label: 'OpenAI · GPT-6 Luna',
      modelId: 'gpt-6-luna',
      modelName: 'GPT-6 Luna',
    },
    { profileId: 'flash', label: 'Hive · deepseek-ai/flash', modelId: 'deepseek-ai/flash' },
  ],
}));
vi.mock('@corral/react/components', () => ({
  fontWeights: { normal: '', semibold: '', bold: '' },
  AgentAvatar: () => null,
  AgentStatusLabel: ({ label }: { label: string }) => <span>{label}</span>,
  Button: ({ children, variant: _v, size: _s, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
  Dialog: ({ children, open }: any) => (open ? children : null),
  DialogContent: ({ children }: any) => <div role="dialog">{children}</div>,
  DialogHeader: ({ children }: any) => children,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
  DialogPanel: ({ children }: any) => children,
  DialogFooter: ({ children }: any) => children,
}));

import { MeetingParticipants } from './MeetingParticipants.tsx';
import { NEW_MEETING } from './newMeetingRequest.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
  services.live = true;
});

const view = {
  config: {
    participants: [
      // Still named after its model: the name and the model would read the same.
      { participantId: 'p1', name: 'OpenAI · Test A', modelProfile: 'model-a' },
      { participantId: 'p2', name: 'Reviewer', modelProfile: 'model-b' },
    ],
    secretary: { modelProfile: 'model-a' },
  },
  rounds: [],
} as unknown as MeetingView;

it('distinguishes simulated participants and secretary from matching configured profile IDs', () => {
  services.live = false;
  const container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  act(() =>
    root?.render(
      <MeetingParticipants view={view} projectId="project_1" open onOpenChange={() => {}} />,
    ),
  );
  const reviewer = container.querySelector('[data-participant="p2"]');
  expect(reviewer?.textContent).toContain('simulationVariantB');
  expect(reviewer?.textContent).not.toContain('OpenAI');
  expect(container.querySelector('[data-participant="secretary"]')?.textContent).toContain(
    'simulationVariantA',
  );
});

it('lists each participant with a short role, and says nothing of answering, waiting or failing', () => {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const withRole = {
    ...view,
    config: {
      ...view.config,
      participants: [
        { ...view.config.participants[0], role: '설계' },
        { ...view.config.participants[1], role: '검토' },
      ],
    },
    rounds: [
      {
        participantIds: ['p1', 'p2'],
        answers: [
          { participantId: 'p1', status: 'running', order: 1 },
          { participantId: 'p2', status: 'waiting' },
        ],
      },
      {
        participantIds: ['secretary'],
        answers: [{ participantId: 'secretary', status: 'failed' }],
      },
    ],
  } as unknown as MeetingView;
  act(() =>
    root?.render(
      <MeetingParticipants view={withRole} projectId="project_1" open onOpenChange={() => {}} />,
    ),
  );
  // Nobody in the list is a button.
  expect(host.querySelectorAll('ul button')).toHaveLength(0);
  expect(host.querySelector('[role="dialog"] ul')?.getAttribute('aria-label')).toBe('participants');
  const [first, second] = [...host.querySelectorAll('li')].map((item) => item.textContent);
  expect(first).toContain('설계');
  expect(first?.match(/OpenAI · Test A/g)).toHaveLength(1);
  expect(second).toContain('Reviewer');
  expect(second).toContain('검토');
  expect(second).toContain('OpenAI · Test B');
  // The answer rows and the activity bar say who answers, waits or failed.
  expect(host.textContent).not.toMatch(/status\./);
  expect(host.querySelector('[data-state]')).toBeNull();
  const secretary = host.querySelector('[data-participant="secretary"]')?.textContent ?? '';
  expect(secretary).not.toContain('설계');
  expect(secretary).not.toContain('검토');
});

it('shows a participant named after its model once, and a renamed one with its model', () => {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() =>
    root?.render(
      <MeetingParticipants view={view} projectId="project_1" open onOpenChange={() => {}} />,
    ),
  );
  const [first, second] = [...host.querySelectorAll('li')].map((item) => item.textContent);
  expect(first?.match(/OpenAI · Test A/g)).toHaveLength(1);
  expect(second).toContain('Reviewer');
  expect(second).toContain('OpenAI · Test B');
});

it('shows a participant that kept its default name once, and a numbered one with its model', () => {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const named = {
    ...view,
    config: {
      participants: [
        { participantId: 'p1', name: 'GPT-6 Luna', modelProfile: 'luna' },
        { participantId: 'p2', name: 'Flash', modelProfile: 'flash' },
        { participantId: 'p3', name: 'GPT-6 Luna (2)', modelProfile: 'luna' },
      ],
      secretary: { modelProfile: 'luna' },
    },
  } as unknown as MeetingView;
  act(() =>
    root?.render(
      <MeetingParticipants view={named} projectId="project_1" open onOpenChange={() => {}} />,
    ),
  );
  expect([...host.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
    'GPT-6 Luna',
    'Flash',
    'GPT-6 Luna (2)OpenAI · GPT-6 Luna',
    'secretaryOpenAI · GPT-6 Luna',
  ]);
});

it('asks for a new meeting with the same people, secretary and project, and nothing of the talk', () => {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() =>
    root?.render(
      <MeetingParticipants view={view} projectId="project_1" open onOpenChange={() => {}} />,
    ),
  );
  const asked: unknown[] = [];
  const hear = (event: Event) => asked.push((event as CustomEvent).detail);
  window.addEventListener(NEW_MEETING, hear);
  act(() =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'sameTeam')?.click(),
  );
  window.removeEventListener(NEW_MEETING, hear);
  expect(asked).toEqual([
    {
      projectId: 'project_1',
      seed: { participants: view.config.participants, secretary: view.config.secretary },
    },
  ]);
});

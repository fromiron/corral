// @vitest-environment jsdom

import type {
  AssistantProfile,
  MeetingBotBook,
  MeetingConfig,
  MeetingJudgeOption,
} from '@corral/contracts';
import { createTextAttachment } from '@corral/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createTranslator } from 'use-intl/core';
import { afterEach, expect, it, vi } from 'vitest';
import ko from '../../../../packages/react/src/messages/ko.json' with { type: 'json' };
import { openNewMeeting } from './newMeetingRequest.ts';
import { readComposerDraft } from './sessionDraft.ts';
import type { ProfileInfo } from './useModels.ts';

const picker = createTranslator({ locale: 'ko', messages: ko.Composer.modelPicker });
const state = vi.hoisted(() => ({
  services: {} as Record<string, unknown>,
  profiles: null as ProfileInfo[] | null,
  navigate: vi.fn(),
}));
vi.mock('use-intl', () => ({
  useTranslations: (namespace: string) =>
    namespace === 'Composer.modelPicker'
      ? picker
      : (key: string, values?: { number?: number }) => `${key}${values?.number ?? ''}`,
}));
vi.mock('../services.tsx', () => ({ useServices: () => state.services }));
vi.mock('./useModels.ts', () => ({ useModelProfiles: () => state.profiles }));
vi.mock('../projects.ts', () => ({ projectsChanged: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => state.navigate }));
vi.mock('@corral/react/components', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@corral/react/components')>()),
  AgentAvatar: () => null,
  Input: (props: any) => <input {...props} />,
  Textarea: (props: any) => <textarea {...props} />,
  Button: ({ children, variant: _v, size: _s, ...props }: any) => (
    <button {...props}>{children}</button>
  ),
  Dialog: ({ children }: any) => <div>{children}</div>,
  ModelSelect: ({ label, options, value, onValueChange }: any) => (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      <option value="" />
      {options.map((option: any) => (
        <option key={option.id} value={option.id}>
          {option.name}
        </option>
      ))}
    </select>
  ),
  DialogContent: ({ children }: any) => <div role="dialog">{children}</div>,
  DialogTitle: ({ children }: any) => <h2>{children}</h2>,
  DialogDescription: ({ children }: any) => <p>{children}</p>,
  DialogHeader: ({ children }: any) => <div>{children}</div>,
  DialogFooter: ({ children }: any) => <div>{children}</div>,
  ScrollArea: ({ children }: any) => <div data-scrolls>{children}</div>,
  Collapse: ({ id, open, children }: any) => (
    <div id={id} inert={!open || undefined}>
      {children}
    </div>
  ),
  Tooltip: ({ children }: any) => children,
  Select: ({ label, options, value, onValueChange }: any) => (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      <option value="" />
      {options.map((option: any) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));
// The searchable model field, as a native select over the same rows.
const { NewMeetingHost } = await import('./NewMeeting.tsx');
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});
async function mount(
  profiles: ProfileInfo[] | null,
  live = true,
  book: MeetingBotBook | Error = { bots: [], teams: [] },
  assistant: AssistantProfile | null = null,
  judges?: MeetingJudgeOption[],
  initialJudge: MeetingConfig['judge'] = undefined,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const createSession = vi.fn(async (_input: { meeting: MeetingConfig }) => ({
    ok: true,
    session: { sessionId: 'meeting_1' },
  }));
  state.profiles = profiles;
  state.services = {
    mode: live ? 'server' : 'browser',
    live,
    ...(judges
      ? {
          models: {
            meetingJudges: async () => judges,
            newMeetingJudge: async () => ({ choice: initialJudge ?? null, revision: 'initial' }),
          },
        }
      : {}),
    repository: { createSession },
    assistant: { profile: async () => assistant },
    meetingBots: {
      list: async () => {
        if (book instanceof Error) throw book;
        return book;
      },
    },
  };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = async () => act(async () => root.render(<NewMeetingHost />));
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await render();
  const button = (label: string) =>
    [...container.querySelectorAll('button')].find((item) => item.textContent === label);
  await act(async () => openNewMeeting('project_1'));
  return { container, button, render, createSession };
}
const profile = (profileId: string, available = true): ProfileInfo => ({
  profileId,
  label: profileId,
  available,
});

async function submit(f: Awaited<ReturnType<typeof mount>>) {
  await act(async () =>
    f.container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  return f.createSession.mock.calls.at(-1)?.[0].meeting;
}

it('preselects the stored meeting judge and blocks a disconnected default until a new choice is made', async () => {
  const judge = { kind: 'classifier', provider: 'openai', modelId: 'gpt-6-luna' } as const;
  const f = await mount(
    [profile('one'), profile('two')],
    true,
    undefined,
    null,
    [{ judge, name: 'GPT-6 Luna', providerName: 'OpenAI' }],
    judge,
  );
  expect((await submit(f))?.judge).toEqual(judge);
  const missing = await mount([profile('one'), profile('two')], true, undefined, null, [], judge);
  expect(missing.button('create')?.disabled).toBe(true);
  expect(missing.container.textContent).toContain('judge.missing');
});

it('lets a meeting use recent or inexpensive chat judges without changing the chosen model', async () => {
  const chat = { kind: 'chat', provider: 'google', modelId: 'flash', profileId: 'fast' } as const;
  const dedicated = { kind: 'classifier', provider: 'openai', modelId: 'gpt-6-luna' } as const;
  const f = await mount([profile('fast')], true, undefined, null, [
    {
      judge: { ...chat, modelId: 'pro', profileId: 'large' },
      name: 'Pro',
      providerName: 'Google',
      releaseDate: '2026-09-30',
      price: { input: 2, output: 10 },
    },
    {
      judge: chat,
      name: 'Flash',
      providerName: 'Google',
      releaseDate: '2026-06-15',
      price: { input: 0.1, output: 0.4 },
    },
    { judge: dedicated, name: 'GPT-6 Luna', providerName: 'OpenAI' },
  ]);
  const field = (name: string) => {
    const select = f.container.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`);
    if (!select) throw new Error(`Missing field ${name}`);
    return select;
  };
  const choose = async (name: string, value: string) =>
    act(async () => {
      const node = field(name);
      node.value = value;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    });
  expect(field('judge.method').value).toBe('local');
  await choose('judge.method', 'chat');
  expect(f.button('create')?.disabled).toBe(true);
  expect(
    Array.from(field('judge.model').options)
      .filter((o) => o.value)
      .map((o) => o.textContent),
  ).toEqual(['Pro', 'Flash']);
  await choose('judge.order', 'price');
  const choices = Array.from(field('judge.model').options).filter((o) => o.value);
  expect(choices.map((o) => o.textContent)).toEqual(['Flash', 'Pro']);
  const [cheapest] = choices;
  if (!cheapest) throw new Error('No chat models offered');
  await choose('judge.model', cheapest.value);
  await choose('judge.order', 'newest');
  expect(field('judge.model').value).toBe(cheapest.value);
  expect(f.button('create')?.disabled).toBe(false);
  await choose('judge.method', 'classifier');
  expect(f.button('create')?.disabled).toBe(true);
  const options = Array.from(field('judge.model').options).filter((o) => o.value);
  expect(options.map((o) => o.textContent)).toEqual(['GPT-6 Luna']);
  const [classifier] = options;
  if (!classifier) throw new Error('No dedicated model offered');
  await choose('judge.model', classifier.value);
  expect((await submit(f))?.judge).toEqual(dedicated);
});

/** The text nodes a sighted person reads, without the select's option lists. */
function visibleTexts(root: Element) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: string[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const text = node.nodeValue?.trim();
    if (text && !node.parentElement?.closest('option, .sr-only')) texts.push(text);
  }
  return texts;
}

/** The fields a person can reach: a folded participant's own stay in the page but inert. */
const shownFields = (root: Element) =>
  [...root.querySelectorAll<HTMLElement>('input, select, textarea')].filter(
    (field) => !field.closest('[inert], [hidden]'),
  );

const fold = (f: { container: Element }, number: number) =>
  f.container.querySelector<HTMLButtonElement>(`button[aria-label="participantDetails${number}"]`)!;

async function unfold(f: { container: Element }, number: number) {
  await act(async () => fold(f, number).click());
}

const labelText = (ids: string) =>
  ids
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
    .join(' ');

function accessibleName(element: Element) {
  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy) return labelText(labelledBy);
  const label = element.getAttribute('aria-label');
  if (label) return label;
  const labels = (element as HTMLInputElement).labels;
  if (labels?.length) return [...labels].map((item) => item.textContent?.trim()).join(' ');
  return element.textContent?.trim() ?? '';
}

/** The name of the participant group a field sits in. */
function groupName(element: Element) {
  const group = element.closest('fieldset fieldset, [role="group"]');
  if (!group) return null;
  const labelledBy = group.getAttribute('aria-labelledby');
  if (labelledBy) return labelText(labelledBy);
  return (
    group.getAttribute('aria-label') ??
    group.querySelector(':scope > legend')?.textContent?.trim() ??
    null
  );
}

it('shows the meeting name, each participant’s name and model, the secretary model and the two buttons first', async () => {
  const f = await mount([profile('connected')]);
  expect(shownFields(f.container).map(accessibleName)).toEqual([
    'title',
    'participantName1',
    'participantModel1',
    'participantName2',
    'participantModel2',
    'participantName3',
    'participantModel3',
    'secretaryModel',
  ]);
  expect(f.button('cancel')).toBeDefined();
  expect(f.button('create')).toBeDefined();
  expect([1, 2, 3].map((number) => fold(f, number).getAttribute('aria-expanded'))).toEqual([
    'false',
    'false',
    'false',
  ]);
});

it('opens one participant’s nicknames, role label and role description from its row', async () => {
  const f = await mount([profile('connected')]);
  await unfold(f, 2);
  expect(fold(f, 2).getAttribute('aria-expanded')).toBe('true');
  const opened = document.getElementById(fold(f, 2).getAttribute('aria-controls') ?? '');
  expect(opened && shownFields(opened).map(accessibleName)).toEqual([
    'participantAliases2',
    'participantRoleTag2',
    'participantRoleDescription2',
  ]);
  expect(shownFields(f.container)).toHaveLength(11);
  await unfold(f, 2);
  expect(fold(f, 2).getAttribute('aria-expanded')).toBe('false');
  expect(shownFields(f.container)).toHaveLength(8);
});

it('names no participant in the form’s text, and every control keeps a distinct accessible name', async () => {
  const f = await mount([
    { ...profile('first'), label: 'First model' },
    { ...profile('second'), label: 'Second model' },
  ]);
  const form = f.container.querySelector('form');
  if (!form) throw new Error('Missing the new meeting form');
  // A row is its name and model; the number is in the controls' names only.
  expect(visibleTexts(form).filter((text) => /\d/.test(text))).toEqual([]);
  // The two column words show once, above the rows.
  expect(visibleTexts(form).filter((text) => text === 'nameLabel')).toHaveLength(1);
  expect(visibleTexts(form).filter((text) => text === 'modelLabel')).toHaveLength(1);
  // The comma rule and what callings do sit in the nickname field, not in a sentence above it.
  expect(form.textContent).not.toContain('participantAliasesHint');
  const controls = [...form.querySelectorAll('input, textarea, select, button')];
  const names = controls.map(accessibleName);
  expect(new Set(names).size).toBe(names.length);
  for (const number of [1, 2, 3]) {
    const own = [
      `participantName${number}`,
      `participantModel${number}`,
      `participantDetails${number}`,
      `participantAliases${number}`,
      `participantRoleTag${number}`,
      `participantRoleDescription${number}`,
      `removeParticipant${number}`,
    ].map((name) => controls[names.indexOf(name)]);
    expect(own.every(Boolean)).toBe(true);
    for (const control of own as Element[])
      expect(groupName(control)).toBe(`participantDefault${number}`);
    const [, , details, aliases, , , remove] = own as [
      Element,
      Element,
      Element,
      HTMLInputElement,
      Element,
      Element,
      Element,
    ];
    expect(aliases.placeholder).toBe('aliasesPlaceholder');
    // The fold and Remove are icon buttons: their names are for assistive technology.
    expect(details.textContent?.trim()).toBe('');
    expect(remove.textContent?.trim()).toBe('');
  }
});

it('starts a general chat with distinct model names and optional blank roles', async () => {
  const f = await mount([
    { ...profile('gpt'), label: 'OpenAI · GPT' },
    { ...profile('deepseek'), label: 'Hive · DeepSeek' },
  ]);
  const roles = [...f.container.querySelectorAll('textarea')];
  expect(roles.map((role) => role.value)).toEqual(['', '', '']);
  expect(roles.every((role) => !role.required)).toBe(true);
  const meeting = await submit(f);
  expect(
    meeting?.participants.map(({ name, prompt, modelProfile }) => ({ name, prompt, modelProfile })),
  ).toEqual([
    { name: 'OpenAI · GPT', prompt: '', modelProfile: 'gpt' },
    { name: 'Hive · DeepSeek', prompt: '', modelProfile: 'deepseek' },
    { name: 'OpenAI · GPT (2)', prompt: '', modelProfile: 'gpt' },
  ]);
});

it('saves what the person calls each participant, and leaves it out when blank', async () => {
  const f = await mount([profile('connected')]);
  const aliases = [
    ...f.container.querySelectorAll<HTMLInputElement>('input[aria-label^="participantAliases"]'),
  ];
  const names = [...f.container.querySelectorAll<HTMLInputElement>('fieldset input[required]')];
  expect(aliases).toHaveLength(3);
  expect(shownFields(f.container)).not.toContain(aliases[0]);
  await unfold(f, 1);
  expect(shownFields(f.container)).toContain(aliases[0]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      aliases[0],
      ` 루나, Luna ,luna,, ${names[0]!.value} `,
    );
    aliases[0]!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // Folding it again keeps what was written.
  await unfold(f, 1);
  expect(shownFields(f.container)).not.toContain(aliases[0]);
  const meeting = await submit(f);
  expect(meeting?.participants[0]?.aliases).toEqual(['루나', 'Luna']);
  expect(meeting?.participants[1]).not.toHaveProperty('aliases');
});

it('saves a short role label and leaves it out when blank', async () => {
  const f = await mount([profile('connected')]);
  const roles = [
    ...f.container.querySelectorAll<HTMLInputElement>('input[aria-label^="participantRoleTag"]'),
  ];
  expect(roles).toHaveLength(3);
  expect(roles.every((role) => role.maxLength === 40)).toBe(true);
  const descriptions = [...f.container.querySelectorAll('textarea')];
  expect(descriptions.map((item) => item.getAttribute('aria-label'))).toEqual([
    'participantRoleDescription1',
    'participantRoleDescription2',
    'participantRoleDescription3',
  ]);
  await unfold(f, 1);
  expect(shownFields(f.container)).toContain(roles[0]);
  expect(shownFields(f.container)).toContain(descriptions[0]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      roles[0],
      '  설계  ',
    );
    roles[0]!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const meeting = await submit(f);
  expect(meeting?.participants[0]?.role).toBe('설계');
  expect(meeting?.participants[0]?.prompt).toBe('');
  expect(meeting?.participants[1]).not.toHaveProperty('role');
});

it('development roles are explicit and stay editable', async () => {
  const f = await mount([profile('connected')]);
  expect(f.button('applyDevelopmentRoles')).toBeDefined();
  await act(async () => f.button('applyDevelopmentRoles')!.click());
  const names = [...f.container.querySelectorAll<HTMLInputElement>('fieldset input[required]')];
  expect(names.map((input) => input.value)).toEqual([
    'template.architect.name',
    'template.builder.name',
    'template.tester.name',
  ]);
  const role = f.container.querySelector('textarea')!;
  // What it wrote is open to read and edit, on the three participants it wrote to.
  expect([1, 2, 3].map((number) => fold(f, number).getAttribute('aria-expanded'))).toEqual([
    'true',
    'true',
    'true',
  ]);
  expect(
    shownFields(f.container)
      .filter((field) => field.tagName === 'TEXTAREA')
      .map((field) => (field as HTMLTextAreaElement).value),
  ).toEqual(['template.architect.role', 'template.builder.role', 'template.tester.role']);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      names[0],
      'Designer',
    );
    names[0]!.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      role,
      'Discuss user needs.',
    );
    role.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const meeting = await submit(f);
  expect(meeting?.participants[0]).toMatchObject({
    name: 'Designer',
    prompt: 'Discuss user needs.',
  });
  expect(meeting?.participants[1]?.prompt).toBe('template.builder.role');
  expect(meeting?.participants[2]?.prompt).toBe('template.tester.role');
});

it('names a participant after its model alone, without the provider', async () => {
  const f = await mount([
    {
      ...profile('luna'),
      providerName: 'OpenAI',
      modelId: 'gpt-6-luna',
      modelName: 'GPT-6 Luna',
      label: 'OpenAI · GPT-6 Luna',
    },
    {
      ...profile('flash'),
      providerName: 'Hive',
      modelId: 'deepseek-ai/deepseek-v4.1-flash',
      modelName: null,
      label: 'Hive · deepseek-ai/deepseek-v4.1-flash',
    },
  ]);
  const meeting = await submit(f);
  expect(meeting?.participants.map((item) => item.name)).toEqual([
    'GPT-6 Luna',
    'DeepSeek V4.1 Flash',
    'GPT-6 Luna (2)',
  ]);
});

it('changing models updates only automatic names', async () => {
  const f = await mount([
    { ...profile('first'), label: 'First model' },
    { ...profile('second'), label: 'Second model' },
  ]);
  const names = [...f.container.querySelectorAll<HTMLInputElement>('fieldset input[required]')];
  const models = [...f.container.querySelectorAll<HTMLSelectElement>('fieldset select')];
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      names[1],
      'Partner',
    );
    names[1]!.dispatchEvent(new Event('input', { bubbles: true }));
    models[0]!.value = 'second';
    models[0]!.dispatchEvent(new Event('change', { bubbles: true }));
    models[1]!.value = 'first';
    models[1]!.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const meeting = await submit(f);
  expect(meeting?.participants.map((item) => item.name)).toEqual([
    'Second model',
    'Partner',
    'First model',
  ]);
});

it('repeated long model labels fit the distinct participant name contract', async () => {
  const f = await mount([
    { ...profile('connected'), label: 'Provider · very-long-model-name'.repeat(3) },
  ]);
  await act(async () => f.button('addParticipant')!.click());
  const names = (await submit(f))!.participants.map((item) => item.name);
  expect(names).toHaveLength(4);
  expect(new Set(names).size).toBe(names.length);
  expect(names.every((name) => name.length > 0 && name.length <= 40)).toBe(true);
});

it('live creation waits for real profiles and fills them when loading finishes', async () => {
  const f = await mount(null);
  expect(f.button('create')?.disabled).toBe(true);
  expect(f.container.textContent).not.toContain('model-a');
  state.profiles = [profile('connected')];
  await f.render();
  expect(f.button('create')?.disabled).toBe(false);
  await act(async () =>
    f.container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(f.createSession).toHaveBeenCalledWith(
    expect.objectContaining({
      autoTitle: true,
      meeting: expect.objectContaining({
        participants: expect.arrayContaining([
          expect.objectContaining({ modelProfile: 'connected' }),
        ]),
      }),
    }),
  );
});

it('unavailable roles remain visible until the person removes them before creation', async () => {
  const f = await mount([profile('ready'), profile('offline', false)]);
  const model = f.container.querySelector<HTMLSelectElement>(
    'select[aria-label="participantModel3"]',
  )!;
  await act(async () => {
    model.value = 'offline';
    model.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(f.container.textContent).toContain('unavailableParticipants');
  expect(f.button('create')?.disabled).toBe(true);
  await act(async () => f.button('removeUnavailable')?.click());
  expect(f.button('create')?.disabled).toBe(false);
  await act(async () =>
    f.container
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  const meeting = f.createSession.mock.calls[0]?.[0].meeting;
  expect(meeting?.participants).toHaveLength(2);
  expect(meeting?.participants.every((item) => item.modelProfile === 'ready')).toBe(true);
});

it('says why Create is off beside it, outside the part that scrolls', async () => {
  const f = await mount(null);
  const beside = (text: string) => {
    const said = [...f.container.querySelectorAll('[role="status"], [role="alert"]')].find((item) =>
      item.textContent?.includes(text),
    );
    return Boolean(said) && !said?.closest('[data-scrolls]');
  };
  expect(beside('modelsLoading')).toBe(true);
  state.profiles = [profile('offline', false)];
  await f.render();
  expect(beside('noConnectedModels')).toBe(true);
  state.profiles = [profile('ready'), profile('offline', false)];
  await f.render();
  const pick = async (label: string) => {
    const model = f.container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    await act(async () => {
      model.value = 'offline';
      model.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  await pick('participantModel2');
  await pick('secretaryModel');
  expect(beside('unavailableParticipants')).toBe(true);
  expect(beside('secretaryUnavailable')).toBe(true);
  expect(f.button('removeUnavailable')?.closest('[data-scrolls]')).toBeNull();
  expect(f.button('create')?.disabled).toBe(true);
});

it('with no connected model says only that, leaves the models empty and offers to connect one', async () => {
  const f = await mount([profile('model-a', false)]);
  const said = [...f.container.querySelectorAll('[role="alert"]')].map((item) => item.textContent);
  expect(said).toEqual([expect.stringContaining('noConnectedModels')]);
  expect(visibleTexts(f.container).join(' ')).not.toContain('model-a');
  const models = [...f.container.querySelectorAll<HTMLSelectElement>('select')];
  expect(models.length).toBeGreaterThan(0);
  expect(models.every((select) => select.value === '')).toBe(true);
  expect(f.button('create')?.disabled).toBe(true);
  state.navigate.mockClear();
  await act(async () => f.button('connectModel')!.click());
  expect(state.navigate).toHaveBeenCalledWith(expect.objectContaining({ to: expect.any(String) }));
  expect(f.container.querySelector('[role="dialog"]')).toBeNull();
});

it('labels simulated models in Korean and saves the chosen IDs with numbered participant names', async () => {
  const f = await mount(null, false);
  const participant = f.container.querySelector<HTMLSelectElement>(
    '[aria-label="participantModel1"]',
  );
  const secretary = f.container.querySelector<HTMLSelectElement>('[aria-label="secretaryModel"]');
  if (!participant || !secretary) throw new Error('Missing meeting model choices');
  const options = [...participant.options].filter((option) => option.value);
  expect(options.map((option) => [option.value, option.text])).toEqual([
    ['model-a', '시뮬레이션 A'],
    ['model-b', '시뮬레이션 B'],
  ]);
  expect(secretary.selectedOptions[0]?.text).toBe('시뮬레이션 A');
  await act(async () => {
    participant.value = 'model-b';
    participant.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const meeting = await submit(f);
  expect(meeting?.participants[0]?.modelProfile).toBe('model-b');
  expect(meeting?.secretary.modelProfile).toBe('model-a');
  expect(meeting?.participants.map((item) => item.name)).toEqual([
    'participantDefault1',
    'participantDefault2',
    'participantDefault3',
  ]);
  expect(meeting?.participants.every((item) => item.prompt === '')).toBe(true);
});

it('does not use an internal profile ID as a participant display name', async () => {
  const f = await mount([profile('internal_profile_id')]);
  expect((await submit(f))?.participants.map((item) => item.name)).toEqual([
    'participantDefault1',
    'participantDefault2',
    'participantDefault3',
  ]);
});

const savedAt = '2026-12-23T00:00:00.000Z';
const bot = (botId: string, extra: object = {}) => ({
  botId,
  name: botId,
  prompt: `${botId} speaks.`,
  face: 'fox' as const,
  revision: 1,
  updatedAt: savedAt,
  ...extra,
});
const press = (f: Awaited<ReturnType<typeof mount>>, label: string) =>
  act(async () => {
    const found = f.button(label);
    if (!found) throw new Error(`no button ${label}`);
    found.click();
  });
const check = (f: { container: Element }, name: string) =>
  act(async () => {
    const box = [...f.container.querySelectorAll<HTMLElement>('[role="checkbox"]')].find((item) =>
      item.getAttribute('aria-label')?.startsWith(name),
    );
    if (!box) throw new Error(`no bot ${name}`);
    box.click();
  });

it('calls a saved team with its secretary, and a bot whose model is gone gets a connected one', async () => {
  const f = await mount([profile('ready'), profile('spare'), profile('offline', false)], true, {
    bots: [
      bot('Mina', { role: 'Security', model: { modelProfile: 'spare' } }),
      bot('Taro', { model: { modelProfile: 'offline' } }),
    ],
    teams: [
      {
        teamId: 'team_1',
        name: 'Safety',
        botIds: ['Mina', 'Taro'],
        secretary: { modelProfile: 'spare' },
        revision: 1,
        updatedAt: savedAt,
      },
    ],
  });
  await press(f, 'Safety');
  expect(f.button('Safety')?.getAttribute('aria-pressed')).toBe('true');
  const meeting = await submit(f);
  expect(meeting?.participants).toEqual([
    {
      participantId: 'p1',
      botId: 'Mina',
      face: 'fox',
      name: 'Mina',
      role: 'Security',
      prompt: 'Mina speaks.',
      modelProfile: 'spare',
    },
    {
      participantId: 'p2',
      botId: 'Taro',
      face: 'fox',
      name: 'Taro',
      prompt: 'Taro speaks.',
      modelProfile: 'spare',
    },
  ]);
  expect(meeting?.secretary).toEqual({ modelProfile: 'spare' });
});

it('seats the chosen bots in place of the untouched defaults and leaves the roster alone on cancel', async () => {
  const f = await mount([profile('ready')], true, { bots: [bot('Mina'), bot('Taro')], teams: [] });
  await press(f, 'pick');
  await check(f, 'Mina');
  await press(f, 'cancel');
  expect(f.container.querySelectorAll('input[required]')).toHaveLength(3);
  await press(f, 'pick');
  await check(f, 'Mina');
  await check(f, 'Taro');
  await press(f, 'seat');
  expect((await submit(f))?.participants.map((item) => item.name)).toEqual(['Mina', 'Taro']);
});

it('creates a meeting as before when the saved bots cannot be read', async () => {
  const f = await mount([profile('ready')], true, new Error('down'));
  await press(f, 'pick');
  expect(f.container.querySelector('[role="alert"]')?.textContent).toContain('loadFailed');
  await press(f, 'cancel');
  expect((await submit(f))?.participants).toHaveLength(3);
});

it('has the opening question and its attachment in the new meeting before going there', async () => {
  const f = await mount([profile('ready')]);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
  });
  await act(async () => root.render(<NewMeetingHost />));
  const attachment = createTextAttachment('review.txt', 'text/plain', 'README.md:1');
  await act(async () =>
    openNewMeeting('project_1', {
      title: 'Session',
      draft: { text: 'Which of these?', attachments: [attachment] },
    }),
  );
  let held: unknown;
  state.navigate.mockImplementationOnce(async () => {
    held = readComposerDraft('meeting_1');
  });
  expect(host.querySelector('input')?.value).toBe('Session');
  await act(async () =>
    host
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
  );
  expect(f.createSession).toHaveBeenCalledTimes(1);
  expect(held).toMatchObject({ text: 'Which of these?', attachments: [attachment] });
});

it('gives the meeting the assistant’s name and model, and seats nobody under that name', async () => {
  const bot = { botId: 'b', revision: 1, name: '코리', prompt: '', face: 'cat' } as const;
  const f = await mount(
    [profile('one'), profile('two')],
    true,
    { bots: [bot], teams: [] } as never,
    {
      name: '코리',
      face: 'horse',
      model: { modelProfile: 'two' },
      instructions: '짧게.',
      revision: 1,
      updatedAt: '2026-12-24T00:00:00.000Z',
    },
  );
  const name = f.container.querySelector<HTMLInputElement>('[aria-label="participantName1"]')!;
  const write = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, text);
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await write('코리');
  expect(await submit(f)).toBeUndefined();
  await write('Moa');
  expect((await submit(f))?.secretary).toEqual({ modelProfile: 'two', name: '코리' });
});

it('a meeting the person named keeps that name', async () => {
  const f = await mount([profile('connected')]);
  const name = f.container.querySelector<HTMLInputElement>(
    'input[type="text"], input:not([type])',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      name,
      '가격 정책',
    );
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await submit(f);
  expect(f.createSession).toHaveBeenCalledWith(
    expect.objectContaining({ title: '가격 정책', autoTitle: false }),
  );
});

it('asks before Cancel throws away what was written, and closes at once when nothing was', async () => {
  const f = await mount([profile('one'), profile('two')]);
  const press = async (label: string) => act(async () => f.button(label)?.click());
  await press('cancel');
  expect(f.container.querySelector('form')).toBeNull();

  await act(async () => openNewMeeting('project_1'));
  const name = f.container.querySelector<HTMLInputElement>('input');
  if (!name) throw new Error('Missing the meeting name');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      name,
      'Release review',
    );
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await press('cancel');
  expect(f.container.querySelector('[role="alert"]')?.textContent).toBe('unsaved');
  await press('keepEditing');
  expect(f.container.querySelector('[role="alert"]')).toBeNull();
  expect(f.container.querySelector('input')?.value).toBe('Release review');
  await press('cancel');
  await press('discard');
  expect(f.container.querySelector('form')).toBeNull();
});

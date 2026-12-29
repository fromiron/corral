import type { ExternalAgentView, ModelChoice } from '@corral/contracts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { ServicesProvider, type StudioServices } from '../../../apps/studio/src/services.tsx';
import { AutoModelMenu } from '../../../apps/studio/src/workbench/AutoModelMenu.tsx';
import {
  type ProfileInfo,
  useModelProfiles,
} from '../../../apps/studio/src/workbench/useModels.ts';
import { DesignKitProvider, type ModelOption, ModelPicker } from '../src/components/index.ts';
import messages from '../src/messages/en.json' with { type: 'json' };

import ko from '../src/messages/ko.json' with { type: 'json' };

const search = { label: 'Search models', noMatch: (query: string) => `No model matches ${query}` };

function many(count: number): ModelOption[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `p${i % 6}:model-${i}`,
    name: `Model ${String(i).padStart(3, '0')}`,
    description: '',
    group: `Provider ${i % 6}`,
    keywords: `model-${i}`,
  })).sort((a, b) => (a.group ?? '').localeCompare(b.group ?? ''));
}

function Picker(props: Partial<Parameters<typeof ModelPicker>[0]>) {
  return (
    <DesignKitProvider>
      <ModelPicker models={[]} reasoning={null} search={search} {...props} />
    </DesignKitProvider>
  );
}

describe('model picker search and groups', () => {
  it('focuses the search, filters by name, id and provider, and keeps the groups named', async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    render(
      <Picker
        defaultOpen
        value="openai:gpt-6"
        onValueChange={onValueChange}
        models={[
          { id: 'model-a', name: 'GPT-6', description: 'model-a', group: 'Profiles' },
          {
            id: 'openai:gpt-6',
            name: 'GPT-6',
            description: '',
            group: 'OpenAI',
            keywords: 'gpt-6',
          },
          {
            id: 'openai:o9',
            name: 'o9 mini',
            description: '',
            group: 'OpenAI',
            keywords: 'o9-mini',
          },
          {
            id: 'copilot:claude',
            name: 'Claude Opus',
            description: '',
            group: 'GitHub Copilot',
            keywords: 'claude-opus',
          },
        ]}
      />,
    );
    const field = await screen.findByRole('combobox', { name: 'Search models' });
    await waitFor(() => expect(field).toHaveFocus());
    const list = screen.getByRole('listbox');
    expect(
      within(list)
        .getAllByRole('group')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(['Profiles', 'OpenAI', 'GitHub Copilot']);
    // The selection is the active row on open.
    expect(field.getAttribute('aria-activedescendant')).toBe(
      screen.getByRole('option', { name: 'GPT-6', selected: true }).id,
    );

    await user.type(field, 'o9-mini');
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))).toEqual([
      'o9 mini',
    ]);
    await user.clear(field);
    await user.type(field, 'copilot');
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))).toEqual([
      'Claude Opus',
    ]);
    await user.clear(field);
    await user.type(field, 'nothing like it');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No model matches nothing like it')).toBeInTheDocument();

    await user.clear(field);
    await user.type(field, 'gpt');
    // The first match is active; arrows move through the results and Enter picks.
    const options = () => screen.getAllByRole('option');
    expect(field.getAttribute('aria-activedescendant')).toBe(options()[0]?.id);
    await user.keyboard('{ArrowDown}');
    expect(field.getAttribute('aria-activedescendant')).toBe(options()[1]?.id);
    await user.keyboard('{Enter}');
    expect(onValueChange).toHaveBeenLastCalledWith('openai:gpt-6');
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    render(
      <Picker
        value="a"
        models={[
          { id: 'a', name: 'A', description: '', group: 'One' },
          { id: 'b', name: 'B', description: '', group: 'One' },
        ]}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Model: A' });
    await user.click(trigger);
    const field = await screen.findByRole('combobox', { name: 'Search models' });
    await waitFor(() => expect(field).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  it('draws only the rows near the visible part of a long list and keeps the choice in view', async () => {
    const user = userEvent.setup();
    const models = many(600);
    const chosen = models[590] as ModelOption;
    render(<Picker defaultOpen value={chosen.id} models={models} />);
    const field = await screen.findByRole('combobox', { name: 'Search models' });
    const drawn = screen.getAllByRole('option');
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.length).toBeLessThan(60);
    // The current choice is drawn (scrolled to) on open.
    const current = screen.getByRole('option', { selected: true });
    expect(current).toHaveAttribute('aria-label', chosen.name);
    expect(screen.getByRole('listbox').scrollTop).toBeGreaterThan(0);
    // A model far down the list is found by typing.
    await user.type(field, 'model-3');
    expect(screen.getAllByRole('option').length).toBeLessThan(60);
    await user.clear(field);
    await user.type(field, 'model-17');
    expect(screen.getAllByRole('option').map((o) => o.getAttribute('aria-label'))).toEqual(
      expect.arrayContaining(['Model 017', 'Model 170']),
    );
    // End reaches the last result and draws it.
    await user.clear(field);
    await user.keyboard('{End}');
    const last = models.at(-1) as ModelOption;
    await waitFor(() =>
      expect(field.getAttribute('aria-activedescendant')).toBe(
        screen.getByRole('option', { name: last.name }).id,
      ),
    );
    act(() => {
      fireEvent.scroll(screen.getByRole('listbox'), { target: { scrollTop: 0 } });
    });
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-label', models[0]?.name);
  });

  it('is placed as it opens again, so the first pointer over it does not move its rows', async () => {
    const user = userEvent.setup();
    render(<Picker models={many(40)} />);
    const trigger = screen.getByRole('button', { name: /Model/ });
    await user.click(trigger);
    await screen.findByRole('listbox');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    await user.click(trigger);
    const list = await screen.findByRole('listbox');
    act(() => {
      list.scrollTop = 27;
    });
    fireEvent.pointerMove(screen.getAllByRole('option')[1] as HTMLElement);
    expect(list.scrollTop).toBe(27);
  });

  it('scrolls farther to reveal the last two-line option when text size doubles', async () => {
    const models = many(40).map((model) => ({ ...model, description: 'A second line' }));
    const root = document.documentElement;
    const original = root.style.fontSize;
    const reachEnd = async (fontSize: string) => {
      root.style.fontSize = fontSize;
      const { unmount } = render(<Picker defaultOpen models={models} />);
      const field = await screen.findByRole('combobox', { name: 'Search models' });
      fireEvent.keyDown(field, { key: 'End' });
      const last = screen.getAllByRole('option').at(-1);
      expect(last).toHaveAttribute('aria-posinset', String(models.length));
      expect(field).toHaveAttribute('aria-activedescendant', last?.id);
      const top = screen.getByRole('listbox').scrollTop;
      unmount();
      return top;
    };
    try {
      const normal = await reachEnd('16px');
      expect(await reachEnd('32px')).toBeGreaterThan(normal);
    } finally {
      root.style.fontSize = original;
    }
  });

  it('names as active only a row that is drawn, and gives each drawn row its place in the list', async () => {
    const models = many(600);
    const chosen = models[590] as ModelOption;
    render(<Picker defaultOpen value={chosen.id} models={models} />);
    const field = await screen.findByRole('combobox', { name: 'Search models' });
    const active = () => field.getAttribute('aria-activedescendant');
    expect(document.getElementById(active() ?? '')).toHaveAttribute('aria-label', chosen.name);
    // Scrolled away from the active row, the field names no row that is not there.
    act(() => {
      fireEvent.scroll(screen.getByRole('listbox'), { target: { scrollTop: 0 } });
    });
    const named = active();
    expect(named === null || document.getElementById(named) !== null).toBe(true);
    // Each drawn row says where it stands among all the matching rows.
    const first = screen.getAllByRole('option')[0];
    expect(first).toHaveAttribute('aria-setsize', '600');
    expect(first).toHaveAttribute('aria-posinset', '1');
    await userEvent.setup().type(field, 'model-17');
    const matches = screen.getAllByRole('option');
    expect(matches[0]).toHaveAttribute('aria-setsize', '11');
    expect(matches.map((o) => o.getAttribute('aria-posinset'))).toEqual(
      matches.map((_, i) => String(i + 1)),
    );
  });

  it('keeps the active row on the same model when the list is read again', async () => {
    const user = userEvent.setup();
    const first: ModelOption[] = [
      { id: 'a', name: 'A', description: '', group: 'One' },
      { id: 'b', name: 'B', description: '', group: 'One' },
      { id: 'c', name: 'C', description: '', group: 'One' },
    ];
    let reload: (models: ModelOption[]) => void = () => {};
    function Reloading() {
      const [models, setModels] = useState(first);
      reload = setModels;
      return <Picker defaultOpen value="a" models={models} />;
    }
    render(<Reloading />);
    const field = await screen.findByRole('combobox', { name: 'Search models' });
    await waitFor(() => expect(field).toHaveFocus());
    await user.keyboard('{ArrowDown}');
    const activeName = () =>
      document
        .getElementById(field.getAttribute('aria-activedescendant') ?? '')
        ?.getAttribute('aria-label');
    expect(activeName()).toBe('B');
    // A model added at the top moves every index; the active row stays on B.
    act(() => reload([{ id: 'z', name: 'Z', description: '', group: 'One' }, ...first]));
    expect(activeName()).toBe('B');
  });
});

describe('composer model sources', () => {
  const gpt = {
    profileId: 'openai:gpt-6',
    source: 'connection',
    provider: 'openai',
    providerName: 'OpenAI',
    modelId: 'gpt-6',
    modelName: 'GPT-6',
    available: true,
    method: 'api_key',
  };
  const codex = {
    ...gpt,
    profileId: 'openai-codex:gpt-6',
    provider: 'openai-codex',
    providerName: 'OpenAI Codex',
    method: 'oauth',
  };

  type ListedProfile = typeof gpt & { disabled?: boolean };
  function show(
    profiles: [ListedProfile, ...ListedProfile[]],
    connections: { providerId: string; source: string }[] = [],
    locale = 'en',
  ) {
    const models = { profiles: async () => profiles, auth: async () => connections };
    const onChange = vi.fn();
    function Menu() {
      const available = useModelProfiles();
      const [choice, setChoice] = useState<ModelChoice>({ modelProfile: profiles[0].profileId });
      if (!available) return null;
      return (
        <AutoModelMenu
          profiles={available}
          value={choice}
          onChange={(next) => {
            onChange(next);
            setChoice(next);
          }}
          showReasoning
          open
          disabled={false}
          onOpenChange={vi.fn()}
        />
      );
    }
    render(
      <IntlProvider locale={locale} messages={locale === 'ko' ? ko : messages} timeZone="UTC">
        <DesignKitProvider>
          <ServicesProvider services={{ models } as unknown as StudioServices}>
            <Menu />
          </ServicesProvider>
        </DesignKitProvider>
      </IntlProvider>,
    );
    return onChange;
  }

  it('distinguishes an environment API key from the Codex CLI login through keyboard selection', async () => {
    const user = userEvent.setup();
    const onChange = show(
      [gpt, codex],
      [
        { providerId: 'openai', source: 'environment' },
        { providerId: 'openai-codex', source: 'codex-cli' },
      ],
    );
    const trigger = await screen.findByRole('button', { name: /^Model: GPT-6/ });
    expect(trigger).toHaveTextContent('OpenAI API key');
    expect(trigger).toHaveAccessibleName(/OpenAI API key/);
    const key = screen.getByRole('option', { selected: true });
    expect(key).toHaveTextContent('OpenAI API key');
    expect(key).toHaveAccessibleName(/OpenAI API key.*Environment credential/);
    expect(screen.getByText('Environment credential')).toBeVisible();
    const field = screen.getByRole('combobox', { name: 'Search models' });
    await user.type(field, 'Codex CLI');
    const cli = screen.getByRole('option');
    expect(cli).toHaveTextContent('Codex CLI');
    expect(cli).toHaveAccessibleName(/GPT-6.*Codex CLI/);
    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ modelProfile: codex.profileId });
    expect(trigger).toHaveAccessibleName(/GPT-6.*Codex CLI/);
    expect(trigger).toHaveTextContent('Codex CLI');
  });

  it.each([gpt, codex])(
    'identifies a single saved $provider OAuth login as a ChatGPT subscription',
    async (profile) => {
      show(
        [{ ...profile, method: 'oauth' }],
        [{ providerId: profile.provider, source: 'corral' }],
        'ko',
      );
      const trigger = await screen.findByRole('button', { name: /^모델: GPT-6/ });
      expect(trigger).toHaveTextContent('ChatGPT 구독');
      expect(trigger).toHaveAccessibleName(/ChatGPT 구독/);
      expect(screen.getByRole('option')).toHaveTextContent('ChatGPT 구독');
      expect(screen.getByRole('option')).not.toHaveTextContent('Codex CLI');
    },
  );

  it('keeps the provider visible when two saved logins share the same subscription label', async () => {
    show(
      [{ ...gpt, method: 'oauth' }, codex],
      [
        { providerId: 'openai', source: 'corral' },
        { providerId: 'openai-codex', source: 'corral' },
      ],
    );
    const trigger = await screen.findByRole('button', { name: /^Model: GPT-6/ });
    expect(trigger).toHaveTextContent('ChatGPT subscription');
    const other = screen.getByRole('option', { selected: false });
    expect(other).toHaveTextContent('OpenAI Codex');
    fireEvent.click(other);
    expect(trigger).toHaveAccessibleName(/OpenAI Codex/);
    expect(trigger).toHaveAccessibleName(/ChatGPT subscription/);
  });

  it('shows providers only for duplicate names outside OpenAI, even when search hides a match', async () => {
    const user = userEvent.setup();
    const cloud = { ...gpt, provider: 'cloud', providerName: 'Cloud', profileId: 'cloud:gpt-6' };
    show([
      cloud,
      { ...gpt, provider: 'gateway', providerName: 'Gateway', profileId: 'gateway:gpt-6' },
      { ...cloud, modelName: 'One', modelId: 'one', profileId: 'cloud:one' },
    ]);
    const trigger = await screen.findByRole('button', { name: /^Model: GPT-6/ });
    expect(trigger).toHaveTextContent('Cloud');
    expect(screen.getByRole('option', { name: 'One' }).textContent).toBe('One');
    await user.type(screen.getByRole('combobox'), 'gateway');
    expect(screen.getByRole('option')).toHaveTextContent('Gateway');
    expect(screen.getByRole('option')).toHaveAccessibleName(/GPT-6.*Gateway/);
  });

  it('keeps a disabled saved profile unavailable and omits other disabled models', async () => {
    const onChange = show([
      { ...gpt, disabled: true },
      { ...gpt, profileId: 'openai:o9', modelId: 'o9', modelName: 'o9', disabled: true },
      codex,
    ]);
    const saved = await screen.findByRole('option', { selected: true });
    expect(saved).toHaveAccessibleName('openai:gpt-6, Unavailable model');
    expect(saved).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.getByRole('option', { name: /GPT-6/ })).toHaveAttribute('aria-selected', 'false');
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('composer picker groups', () => {
  const profiles: ProfileInfo[] = [
    {
      profileId: 'model-a',
      source: 'profile',
      provider: 'openai',
      providerName: 'OpenAI',
      modelId: 'gpt-6-luna',
      modelName: 'GPT-6 Luna',
      label: 'OpenAI · GPT-6 Luna',
      available: true,
    },
    {
      profileId: 'gpt-6-sol',
      source: 'profile',
      provider: 'openai',
      providerName: 'OpenAI',
      modelId: 'gpt-6-sol',
      modelName: 'GPT-6 Sol',
      label: 'OpenAI · GPT-6 Sol',
      available: true,
    },
    {
      profileId: 'openai:o9',
      source: 'connection',
      provider: 'openai',
      providerName: 'OpenAI',
      modelId: 'o9',
      modelName: 'o9',
      label: 'OpenAI · o9',
      available: true,
    },
    {
      profileId: 'github-copilot:claude-opus',
      source: 'connection',
      provider: 'github-copilot',
      providerName: 'GitHub Copilot',
      modelId: 'claude-opus',
      modelName: 'Claude Opus',
      label: 'GitHub Copilot · Claude Opus',
      available: true,
    },
  ];

  it.each(['en', 'ko'])(
    'announces the highlighted ACP boundary before selection and removes it on return to Pi in %s',
    async (locale) => {
      const user = userEvent.setup();
      const words = locale === 'ko' ? ko : messages;
      const agent: ExternalAgentView = {
        agentId: 'runner',
        name: 'Fixture',
        command: ['fixture'],
        preset: 'custom',
        protocol: 'acp-v1',
        probeState: 'ready',
        detectedVersion: '9.8',
        detectedProtocolVersion: 2,
        authMethods: 'advertised',
        lastCheckedAt: null,
        diagnostics: null,
        observed: {
          binary: 'found',
          auth: 'required',
          runnable: 'ready',
          catalog: {
            state: 'not_queried',
            observedAt: null,
            agentVersion: null,
            modelConfigId: null,
            defaultModelId: null,
            models: [],
            options: [],
            confirmed: [],
            probeWarnings: [],
            failure: null,
          },
        },
      };
      function Menu() {
        const [choice, setChoice] = useState<ModelChoice>({ modelProfile: 'model-a' });
        return (
          <AutoModelMenu
            profiles={profiles.slice(0, 1)}
            agents={[agent]}
            value={choice}
            onChange={setChoice}
            showReasoning
            open
            disabled={false}
            onOpenChange={vi.fn()}
          />
        );
      }
      render(
        <IntlProvider locale={locale} messages={words} timeZone="UTC">
          <DesignKitProvider>
            <Menu />
          </DesignKitProvider>
        </IntlProvider>,
      );
      const field = await screen.findByRole('combobox', {
        name: words.Composer.modelPicker.search,
      });
      await waitFor(() => expect(field).toHaveFocus());
      const panel = screen.getByRole('dialog');
      const boundary = locale === 'ko' ? /Corral 샌드박스/ : /no Corral sandbox/i;
      expect(panel).not.toHaveTextContent(boundary);
      const runner = within(panel).getByRole('option', { name: /Fixture/ });
      expect(runner).toHaveAccessibleDescription(boundary);
      expect(runner).toHaveTextContent(words.ExternalAgents.observed.runnable.ready);
      await user.keyboard('{End}');
      expect(panel).not.toHaveTextContent(boundary);
      await user.click(
        within(panel).getByRole('button', {
          name: locale === 'ko' ? '실행 범위' : 'Execution scope',
        }),
      );
      expect(panel).toHaveTextContent(boundary);
      expect(panel).toHaveTextContent(
        locale === 'ko' ? /내부 모델 요청.*전체 맥락/ : /internal model requests.*full context/i,
      );
      expect(panel).not.toHaveTextContent('ACP v2');
      expect(panel).toHaveTextContent(words.ExternalAgents.observed.auth.required);
      expect(within(panel).getByRole('group', { name: /Pi/ })).toHaveTextContent('GPT-6 Luna');
      expect(within(panel).getByRole('group', { name: /ACP/ })).not.toHaveAccessibleName(
        /Agent-reported|에이전트 보고/,
      );
      await user.click(field);
      await user.keyboard('{Enter}');
      const trigger = screen.getByRole('button', { name: /^(Model|모델): .*Fixture/ });
      expect(trigger).toHaveAccessibleDescription(boundary);
      expect(trigger).toHaveTextContent('ACP');
      expect(screen.queryByRole('radiogroup', { name: words.Reasoning.label })).toBeNull();
      await user.keyboard('{Home}{Enter}');
      expect(trigger).not.toHaveAccessibleDescription(boundary);
      expect(screen.getByRole('radiogroup', { name: words.Reasoning.label })).toBeInTheDocument();
      expect(panel).not.toHaveTextContent(boundary);
    },
  );

  it('updates the notice to the hovered ACP agent when another ACP agent is currently selected', async () => {
    const user = userEvent.setup();
    const makeAgent = (id: string, name: string, version: 1 | 2): ExternalAgentView => ({
      agentId: id,
      name,
      command: [id],
      preset: 'custom',
      protocol: 'acp-v1',
      probeState: 'ready',
      detectedVersion: '1.0',
      detectedProtocolVersion: version,
      authMethods: 'advertised',
      lastCheckedAt: null,
      diagnostics: null,
      observed: {
        binary: 'found',
        auth: 'accepted',
        runnable: 'ready',
        catalog: {
          state: 'not_queried',
          observedAt: null,
          agentVersion: null,
          modelConfigId: null,
          defaultModelId: null,
          models: [],
          options: [],
          confirmed: [],
          probeWarnings: [],
          failure: null,
        },
      },
    });
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <DesignKitProvider>
          <AutoModelMenu
            profiles={profiles.slice(0, 1)}
            agents={[makeAgent('agent-a', 'Agent Alpha', 2), makeAgent('agent-b', 'Agent Beta', 1)]}
            value={{ modelProfile: 'model-a', externalAgent: { agentId: 'agent-a' } }}
            onChange={vi.fn()}
            showReasoning
            open
            disabled={false}
            onOpenChange={vi.fn()}
          />
        </DesignKitProvider>
      </IntlProvider>,
    );
    const panel = await screen.findByRole('dialog');
    expect(panel).not.toHaveTextContent('Detected protocol');
    expect(within(panel).getByRole('option', { name: /Agent Alpha/ })).toHaveAccessibleDescription(
      /no Corral sandbox/i,
    );
    const beta = within(panel).getByRole('option', { name: /Agent Beta/ });
    await user.pointer({ target: beta });
    expect(beta).toHaveAccessibleDescription(/no Corral sandbox/i);
    expect(panel).not.toHaveTextContent('Detected protocol');
    expect(
      within(panel).getByRole('button', { name: 'Execution scope' }),
    ).toHaveAccessibleDescription(/Agent Beta/);
  });

  it('groups legacy selections with the same provider without a separate Profiles section', async () => {
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <DesignKitProvider>
          <AutoModelMenu
            value={{ modelProfile: 'model-a' }}
            profiles={profiles}
            showReasoning={false}
            disabled={false}
            open
            onOpenChange={vi.fn()}
            onChange={vi.fn()}
          />
        </DesignKitProvider>
      </IntlProvider>,
    );
    expect(await screen.findByRole('combobox', { name: 'Search models' })).toBeInTheDocument();
    const groups = within(screen.getByRole('listbox')).getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['GitHub Copilot', 'OpenAI']);
    expect(
      within(screen.getByRole('group', { name: 'OpenAI' }))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['GPT-6 Luna · OpenAI', 'GPT-6 Sol · OpenAI', 'o9 · OpenAI']);
    expect(screen.getAllByRole('option', { name: /GPT-6 Luna/ })).toHaveLength(1);
  });

  it('marks a model confirmed to take images and nothing else about images', async () => {
    render(
      <IntlProvider locale="en" messages={messages} timeZone="UTC">
        <DesignKitProvider>
          <AutoModelMenu
            value={{ modelProfile: 'model-a' }}
            profiles={profiles.map((profile, index) => ({
              ...profile,
              imageInput: index === 0 ? true : index === 1 ? false : null,
            }))}
            showReasoning={false}
            disabled={false}
            open
            onOpenChange={vi.fn()}
            onChange={vi.fn()}
          />
        </DesignKitProvider>
      </IntlProvider>,
    );
    await screen.findByRole('combobox', { name: 'Search models' });
    const luna = screen.getByRole('option', { name: /GPT-6 Luna/ });
    expect(luna.getAttribute('aria-label')).toContain('Image input');
    expect(luna.querySelector('[data-mark="image"]')).not.toBeNull();
    const sol = screen.getByRole('option', { name: /GPT-6 Sol/ });
    expect(sol.querySelector('[data-mark="image"]')).toBeNull();
    expect(screen.getByRole('listbox').textContent).not.toMatch(
      /Images supported|Text only|unconfirmed/,
    );
  });
});

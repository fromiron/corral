import type { ModelChoice } from '@corral/contracts';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'use-intl';
import { describe, expect, it, vi } from 'vitest';
import { AutoModelMenu } from '../../../apps/studio/src/workbench/AutoModelMenu.tsx';
import type { ProfileInfo } from '../../../apps/studio/src/workbench/useModels.ts';
import { DesignKitProvider } from '../src/components/index.ts';
import messages from '../src/messages/en.json' with { type: 'json' };

const profiles: ProfileInfo[] = [
  {
    profileId: 'model-a',
    provider: 'openai',
    label: 'Provider A · Model A',
    available: true,
    reasoningCapabilities: { providerDefault: true, levels: ['low', 'medium', 'high', 'xhigh'] },
  },
  {
    profileId: 'model-b',
    label: 'Provider B · Model B',
    available: false,
    reasoningCapabilities: { providerDefault: false, levels: ['low'] },
  },
];

function show(
  value: ModelChoice = { modelProfile: 'model-a', reasoning: { mode: 'fixed', level: 'high' } },
  options: { disabled?: boolean; showReasoning?: boolean } = {},
) {
  const onChange = vi.fn();
  const onOpenChange = vi.fn();
  const result = render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <DesignKitProvider>
        <div data-testid="composer-scroll" style={{ overflow: 'hidden' }}>
          <AutoModelMenu
            value={value}
            profiles={profiles}
            showReasoning={options.showReasoning ?? true}
            disabled={options.disabled ?? false}
            open
            onOpenChange={onOpenChange}
            onChange={onChange}
          />
        </div>
      </DesignKitProvider>
    </IntlProvider>,
  );
  return { ...result, onChange, onOpenChange };
}

describe('composer model picker', () => {
  it('shows actual model and reasoning choices together without unsupported demo controls', async () => {
    show();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('listbox', { name: 'Model' })).toBeInTheDocument();
    const efforts = within(dialog).getByRole('radiogroup', { name: 'Reasoning effort' });
    await waitFor(() =>
      expect(within(efforts).getByRole('radio', { name: 'High', checked: true })).toBeVisible(),
    );
    for (const name of ['Provider default', 'Extra high'])
      expect(within(efforts).getByRole('radio', { name })).toBeVisible();
    expect(screen.getByRole('button', { name: /^Model:/ })).toHaveTextContent('High');
    expect(within(dialog).queryByText('Speed')).toBeNull();
    expect(within(dialog).queryByText('Quality')).toBeNull();
    expect(within(dialog).queryByText('Cost')).toBeNull();
    expect(within(dialog).queryByRole('switch')).toBeNull();
    expect(screen.getByTestId('composer-scroll').contains(dialog)).toBe(false);
  });

  it('preserves the saved reasoning when choosing another model and keeps settings open', () => {
    const { onChange, onOpenChange } = show();
    fireEvent.click(screen.getByRole('option', { name: /Provider B · Model B/ }));
    expect(onChange).toHaveBeenCalledWith({
      modelProfile: 'model-b',
      reasoning: { mode: 'fixed', level: 'high' },
    });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole('option', { name: /Provider A · Model A/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('keeps a missing profile and unsupported requested effort visible rather than falling back', () => {
    show({ modelProfile: 'removed-profile', reasoning: { mode: 'fixed', level: 'max' } });
    const missing = screen.getByRole('option', { name: /removed-profile/ });
    expect(missing).toHaveAttribute('aria-selected', 'true');
    expect(missing).toHaveAttribute('aria-disabled', 'true');
    const effort = screen.getByRole('radio', { name: 'Maximum · Unsupported' });
    expect(effort).toHaveAttribute('aria-checked', 'true');
    expect(effort).toHaveAttribute('aria-disabled', 'true');
  });

  it('does not allow capability-incompatible or pending changes', () => {
    const { onChange } = show(
      { modelProfile: 'model-b', reasoning: { mode: 'fixed', level: 'low' } },
      { disabled: true },
    );
    fireEvent.click(screen.getByRole('option', { name: /Provider A · Model A/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Low' }));
    expect(screen.getByRole('radio', { name: 'Low' })).toHaveAttribute('aria-disabled', 'true');
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Model: Provider B · Model B Low' })).toBeDisabled();
  });

  it('keeps an unsupported provider default selected but only accepts supported replacements', async () => {
    const user = userEvent.setup();
    const { onChange } = show({ modelProfile: 'model-b', reasoning: { mode: 'provider_default' } });
    expect(screen.queryByRole('tablist')).toBeNull();
    const providerDefault = await screen.findByRole('radio', { name: 'Provider default' });
    expect(providerDefault).toHaveAttribute('aria-checked', 'true');
    expect(providerDefault).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('radio', { name: 'Chosen per request' })).toBeNull();
    fireEvent.click(providerDefault);
    expect(onChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole('radio', { name: 'Low' }));
    expect(onChange).toHaveBeenCalledWith({
      modelProfile: 'model-b',
      reasoning: { mode: 'fixed', level: 'low' },
    });
  });

  it('offers one OpenAI default and the supported levels for the selected model', async () => {
    const user = userEvent.setup();
    const { onChange } = show();
    expect(screen.queryByRole('radio', { name: 'Not specified' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Chosen per request' })).toBeNull();
    await user.click(await screen.findByRole('radio', { name: 'Provider default' }));
    expect(onChange).toHaveBeenLastCalledWith({
      modelProfile: 'model-a',
      reasoning: { mode: 'provider_default' },
    });
  });

  it('stars another row without changing the selection or search, and removes it from favorites', async () => {
    const user = userEvent.setup();
    const { onChange, onOpenChange } = show({ modelProfile: 'model-b' });
    const search = screen.getByRole('combobox', { name: 'Search models' });
    await user.type(search, 'Model A');
    const add = screen.getByRole('button', { name: 'Add Provider A · Model A to favorites' });
    expect(add.closest('[role="option"]')).toBeNull();
    await user.click(add);
    expect(search).toHaveValue('Model A');
    expect(screen.getByRole('button', { name: 'All models' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.getByRole('option', { name: /Model A/ })).toHaveAttribute(
      'aria-selected',
      'false',
    );
    await user.tab();
    expect(
      screen.getByRole('button', { name: 'Remove Provider A · Model A from favorites' }),
    ).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.getByText('Click the star beside a model to add it here.')).toBeVisible();
    expect(search).toHaveFocus();
    expect(onChange).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('filters without changing the model and recalls a favorite after reopening', async () => {
    const user = userEvent.setup();
    const first = show();
    await user.click(screen.getByRole('button', { name: 'Add Provider A · Model A to favorites' }));
    await user.click(screen.getByRole('button', { name: 'Favorites' }));
    expect(screen.queryByRole('option', { name: /Model B/ })).toBeNull();
    expect(first.onChange).not.toHaveBeenCalled();
    first.unmount();
    const { onChange } = show({ modelProfile: 'model-b' });
    const search = screen.getByRole('combobox', { name: 'Search models' });
    expect(screen.getByRole('button', { name: 'Favorites' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.queryByRole('option', { name: /Model B/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'openai' }));
    expect(screen.queryByRole('option', { name: /Model B/ })).toBeNull();
    expect(screen.getByRole('option', { name: /Model A/ })).toBeVisible();
    fireEvent.keyDown(search, { key: '1', ctrlKey: true });
    expect(onChange).toHaveBeenCalledWith({ modelProfile: 'model-a' });
    await user.click(
      screen.getByRole('button', { name: 'Remove Provider A · Model A from favorites' }),
    );
  });

  it('omits reasoning controls for a context that does not use them', () => {
    show(undefined, { showReasoning: false });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // The model search is the one combobox left.
    expect(screen.getAllByRole('combobox').map((box) => box.getAttribute('aria-label'))).toEqual([
      'Search models',
    ]);
    expect(screen.queryByRole('radiogroup', { name: 'Reasoning effort' })).toBeNull();
    expect(screen.queryByRole('tablist')).toBeNull();
  });
});

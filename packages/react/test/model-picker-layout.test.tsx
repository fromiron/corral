import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { expect, it, vi } from 'vitest';
import { AutoModelMenu } from '../../../apps/studio/src/workbench/AutoModelMenu.tsx';
import { DesignKitProvider, ModelPicker } from '../src/components/index.ts';
import messages from '../src/messages/en.json' with { type: 'json' };

function show(fixed: boolean) {
  return render(
    <IntlProvider locale="en" messages={messages} timeZone="UTC">
      <DesignKitProvider>
        <AutoModelMenu
          profiles={[
            {
              profileId: 'model',
              label: 'Model',
              available: true,
              reasoningCapabilities: { providerDefault: true, levels: ['low', 'medium', 'high'] },
            },
          ]}
          value={{
            modelProfile: 'model',
            ...(fixed ? { reasoning: { mode: 'fixed' as const, level: 'high' as const } } : {}),
          }}
          showReasoning
          disabled={false}
          open
          onOpenChange={vi.fn()}
          onChange={vi.fn()}
        />
      </DesignKitProvider>
    </IntlProvider>,
  );
}

it('shows fixed effort alongside the model list without a second selector', async () => {
  show(true);
  const panel = screen.getByRole('dialog');
  const efforts = within(panel).getByRole('radiogroup', { name: 'Reasoning effort' });
  await waitFor(() =>
    expect(within(efforts).getByRole('radio', { name: 'High', checked: true })).toBeVisible(),
  );
  expect(within(panel).queryByRole('combobox', { name: 'Reasoning effort' })).toBeNull();
  expect(within(panel).queryByRole('switch')).toBeNull();
});

it('keeps unset distinct from a fixed level', async () => {
  show(false);
  await waitFor(() =>
    expect(screen.getByRole('radio', { name: 'Not specified', checked: true })).toBeVisible(),
  );
  expect(screen.getByRole('radio', { name: 'High', checked: false })).toBeVisible();
  expect(screen.queryByRole('switch')).toBeNull();
});

it('outlines its popup in forced colors, as the menu popup is', () => {
  show(false);
  const popup = screen.getByRole('dialog', { name: 'Model settings' });
  expect(popup).toHaveAttribute('data-slot', 'model-picker-popup');
  // The popup's own outline-none would leave it without an edge where backgrounds are dropped.
  const theme = readFileSync(join(import.meta.dirname, '../src/theme.css'), 'utf8');
  const outlined =
    /@media \(forced-colors: active\) \{\s*([^{]+)\{\s*outline: 1px solid CanvasText;/.exec(
      theme,
    )?.[1];
  expect(outlined).toContain('[data-slot="menu-popup"]');
  expect(outlined).toContain('[data-slot="model-picker-popup"]');
});

it('labels an empty simulated picker without replacing a saved missing model value', () => {
  const { rerender } = render(
    <DesignKitProvider>
      <ModelPicker
        models={[]}
        value=""
        open
        reasoning={null}
        placeholder="Simulation"
        labels={{ empty: 'No connected models in this demo' }}
      />
    </DesignKitProvider>,
  );
  expect(screen.getByRole('button', { name: 'Model: Simulation' })).toHaveTextContent('Simulation');
  expect(screen.getByText('No connected models in this demo')).toBeInTheDocument();
  expect(screen.queryByRole('option')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(screen.queryByRole('switch')).toBeNull();
  rerender(
    <DesignKitProvider>
      <ModelPicker models={[]} value="saved-profile" reasoning={null} placeholder="Simulation" />
    </DesignKitProvider>,
  );
  expect(screen.getByRole('button', { name: 'Model: saved-profile' })).toHaveTextContent(
    'saved-profile',
  );
});

import type { AutoModelChoice } from '@corral/contracts';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import { expect, fn, waitFor, within } from 'storybook/test';
import { AutoModelMenu } from '../../../../apps/studio/src/workbench/AutoModelMenu.tsx';
import type { ProfileInfo } from '../../../../apps/studio/src/workbench/useModels.ts';
import { InputMessage } from './ui/input-message.tsx';

const profiles: ProfileInfo[] = [
  {
    profileId: 'first',
    provider: 'openai',
    label: 'Provider A · Model A',
    modelId: 'model-a',
    available: true,
    reasoningCapabilities: { providerDefault: true, levels: ['low', 'medium', 'high', 'xhigh'] },
  },
  {
    profileId: 'second',
    label: 'Provider B · Model B',
    modelId: 'model-b',
    available: false,
    reasoningCapabilities: { providerDefault: false, levels: ['low'] },
  },
];

async function waitForPopup(canvasElement: HTMLElement) {
  const dialog = await within(canvasElement.ownerDocument.body).findByRole('dialog');
  // The kit retains its entrance fade. Contrast is measured at its settled state.
  await waitFor(() => {
    let element: HTMLElement | null = within(dialog).getByRole('listbox');
    while (element) {
      expect(getComputedStyle(element).opacity).toBe('1');
      element = element.parentElement;
    }
  });
  const bounds = dialog.getBoundingClientRect();
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth);
}

const meta = {
  title: 'Composer/ModelPicker',
  component: AutoModelMenu,
  args: {
    profiles,
    value: { modelProfile: 'first', reasoning: { mode: 'fixed', level: 'high' } },
    open: false,
    disabled: false,
    showReasoning: true,
    onChange: fn(),
    onOpenChange: fn(),
  },
  render: function ControlledPicker(args) {
    const [value, setValue] = useState<AutoModelChoice>(args.value);
    const [open, setOpen] = useState(args.open);
    return (
      <div className="h-24 w-80 max-w-full overflow-hidden p-3" data-testid="composer-scroll">
        <AutoModelMenu
          {...args}
          value={value}
          open={open}
          onChange={(next) => {
            setValue(next);
            args.onChange(next);
          }}
          onOpenChange={(next) => {
            setOpen(next);
            args.onOpenChange(next);
          }}
        />
      </div>
    );
  },
  play: async ({ canvasElement }) => waitForPopup(canvasElement),
} satisfies Meta<typeof AutoModelMenu>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = { args: { open: true, value: { modelProfile: 'first' } } };

export const FixedEffort: Story = { args: { open: true } };

export const AllEfforts: Story = {
  args: {
    open: true,
    profiles: profiles.map((profile) => ({
      ...profile,
      reasoningCapabilities: {
        providerDefault: true,
        levels: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      },
    })),
  },
  play: async ({ canvasElement, userEvent, args }) => {
    await waitForPopup(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    const tabs = page.getByRole('tablist', { name: 'Effort' });
    const high = within(tabs).getByRole('tab', { name: /^High$/ });
    high.focus();
    await userEvent.keyboard('{End}');
    await expect(within(tabs).getByRole('tab', { name: 'Maximum' })).toHaveFocus();
    await expect(args.onChange).toHaveBeenLastCalledWith({
      modelProfile: 'first',
      reasoning: { mode: 'fixed', level: 'max' },
    });
    await waitForPopup(canvasElement);
    const assertVisibleMaximum = async () => {
      const maximum = page.getByRole('tab', { name: 'Maximum', selected: true });
      await waitFor(() => {
        const { left, right } = maximum.getBoundingClientRect();
        const strip = page.getByRole('tablist', { name: 'Effort' }).parentElement;
        if (!strip) throw new Error('Missing effort tab strip');
        const bounds = strip.getBoundingClientRect();
        expect(left).toBeGreaterThanOrEqual(bounds.left);
        expect(right).toBeLessThanOrEqual(bounds.right);
      });
    };
    await assertVisibleMaximum();
    await userEvent.keyboard('{Escape}');
    const trigger = within(canvasElement).getByRole('button', { name: /^Model:/ });
    await waitFor(() => expect(trigger).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    await waitForPopup(canvasElement);
    await expect(page.getByRole('combobox', { name: 'Search models' })).toHaveFocus();
    await assertVisibleMaximum();
  },
};

export const MissingProfile: Story = {
  args: {
    open: true,
    value: { modelProfile: 'removed-profile', reasoning: { mode: 'fixed', level: 'max' } },
  },
};

export const KeyboardAndContainment: Story = {
  play: async ({ canvasElement, args, userEvent }) => {
    const canvas = within(canvasElement);
    const page = within(canvasElement.ownerDocument.body);
    const trigger = canvas.getByRole('button', { name: /^Model(: .+)?$/ });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const dialog = await page.findByRole('dialog', { name: 'Model settings' });
    await waitFor(() => expect(dialog).toBeVisible());
    expect(canvas.getByTestId('composer-scroll').contains(dialog)).toBe(false);
    // The search field takes the focus; the arrows move through the list under it.
    const search = within(dialog).getByRole('combobox', { name: 'Search models' });
    await waitFor(() => expect(search).toHaveFocus());
    await userEvent.keyboard('{ArrowDown}{Enter}');
    await expect(args.onChange).toHaveBeenCalledWith({
      modelProfile: 'second',
      reasoning: { mode: 'fixed', level: 'high' },
    });
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(within(dialog).getByRole('tab', { name: 'High · Unsupported' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await userEvent.click(within(dialog).getByRole('tab', { name: 'Low' }));
    await expect(args.onChange).toHaveBeenLastCalledWith({
      modelProfile: 'second',
      reasoning: { mode: 'fixed', level: 'low' },
    });
    const policy = within(dialog).getByRole('combobox', { name: 'Reasoning effort' });
    await userEvent.click(policy);
    await waitFor(() => expect(page.getByRole('option', { name: 'Not specified' })).toBeVisible(), {
      timeout: 10_000,
    });
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(policy).toHaveAttribute('aria-expanded', 'false'));
    await expect(dialog).toBeVisible();
    await waitFor(() => expect(policy).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull());
    await expect(trigger).toHaveFocus();
  },
};

/** Text of the trigger's own words that falls outside the trigger, as a cut name would. */
function clippedWords(trigger: HTMLElement) {
  const bounds = trigger.getBoundingClientRect();
  return [...trigger.querySelectorAll('span')]
    .filter((span) => {
      if (span.children.length) return false;
      const range = document.createRange();
      range.selectNodeContents(span);
      return [...range.getClientRects()].some(
        (rect) =>
          rect.left < bounds.left - 1 ||
          rect.right > bounds.right + 1 ||
          rect.top < bounds.top - 1 ||
          rect.bottom > bounds.bottom + 1,
      );
    })
    .map((span) => span.textContent);
}

// workbench.md: a narrow screen does not cut the model name; the chip takes more lines instead.
export const LongNameNarrow: Story = {
  args: {
    profiles: [
      {
        ...(profiles[0] as ProfileInfo),
        label:
          'Provider A · Long model name verification · reasoning-model-with-a-long-name-2026-10',
      },
    ],
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = canvas.getByRole('button', { name: /^Model(: .+)?$/ });
    const box = canvas.getByTestId('composer-scroll').getBoundingClientRect();
    expect(clippedWords(trigger)).toEqual([]);
    const bounds = trigger.getBoundingClientRect();
    expect(bounds.right).toBeLessThanOrEqual(box.right);
    expect(bounds.height).toBeGreaterThan(28);
  },
};

const LONG_NAME =
  'Provider A · Long model name verification · reasoning-model-with-a-long-name-2026-10';

// composer-flow.md: the one-line tool line keeps its height whatever it holds; a chip's name that
// does not fit shortens on one line and the whole name is read in a tooltip.
export const LongNameSingleToolbar: Story = {
  args: { profiles: [{ ...(profiles[0] as ProfileInfo), label: LONG_NAME }] },
  render: function SingleToolbar(args) {
    return (
      <div className="w-[632px] max-w-full p-3" data-testid="composer-scroll">
        <InputMessage
          toolbar="single"
          value=""
          onValueChange={() => {}}
          textareaProps={{ 'aria-label': 'Request' }}
          leftSlot={
            <>
              <button type="button" className="h-7 px-1.5" data-testid="sibling-chip">
                Team
              </button>
              <span className="ml-auto flex min-w-0 items-center gap-1.5">
                <AutoModelMenu {...args} />
              </span>
            </>
          }
        />
      </div>
    );
  },
  play: async ({ canvasElement }) => {
    // The one-line tool line starts at the `sm` width.
    expect(window.matchMedia('(min-width: 40rem)').matches).toBe(true);
    const canvas = within(canvasElement);
    const trigger = canvas.getByRole('button', { name: /^Model(: .+)?$/ });
    const sibling = canvas.getByTestId('sibling-chip').getBoundingClientRect();
    const box = canvas.getByTestId('composer-scroll').getBoundingClientRect();
    const bounds = trigger.getBoundingClientRect();
    expect(bounds.height).toBeLessThanOrEqual(sibling.height);
    expect(bounds.right).toBeLessThanOrEqual(box.right);
    const name = trigger.querySelector<HTMLElement>('[data-slot="model-picker-name"]');
    expect(name?.textContent).toBe(LONG_NAME);
    expect(name?.title).toBe(LONG_NAME);
    expect(name?.scrollWidth).toBeGreaterThan(name?.clientWidth ?? 0);
  },
};

export const Dark: Story = {
  args: { open: true },
  decorators: [
    function DarkTheme(Story) {
      useEffect(() => {
        const root = document.documentElement;
        const previous = root.className;
        root.classList.remove('light');
        root.classList.add('dark');
        return () => {
          root.className = previous;
        };
      }, []);
      return <div className="bg-background p-3">{Story()}</div>;
    },
  ],
};

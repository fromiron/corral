/// <reference types="vite/client" />
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { useTranslations } from 'use-intl';
import GitHistoryPatch from '../../../../apps/studio/src/workbench/GitHistoryPatch.tsx';
import { Button, CopyTextButton, EmptyView, Select } from './index.ts';

const meta = { title: 'Workbench/Git action controls' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const create = fn();
function ChooseBase() {
  const git = useTranslations('Git'),
    files = useTranslations('Files'),
    commands = useTranslations('Commands');
  const [ref, setRef] = useState('HEAD');
  const [created, setCreated] = useState<string | null>(null);
  if (created)
    return (
      <section className="w-72 max-w-full" aria-label={files('copyHeading')}>
        <p role="status">{created}</p>
      </section>
    );
  return (
    <section className="w-72 max-w-full" aria-label={files('copyHeading')}>
      <EmptyView
        title={files('noCopyTitle')}
        action={{
          label: commands('makeCopy'),
          before: (
            <Select
              variant="chip"
              size="compact"
              label={git('baseBranch')}
              value={ref}
              onValueChange={setRef}
              options={[
                { value: 'HEAD', label: git('originalHead') },
                { value: 'release', label: 'release' },
              ]}
            />
          ),
          onClick: () => {
            create(ref);
            setCreated(ref);
          },
        }}
      />
    </section>
  );
}
export const KoreanWorktree: Story = {
  globals: { locale: 'ko' },
  render: () => <ChooseBase />,
  play: async ({ canvasElement }) => {
    create.mockClear();
    const canvas = within(canvasElement);
    const picker = canvas.getByRole('combobox', { name: '기준 브랜치' });
    await expect(picker).toHaveTextContent('원본 HEAD');
    await userEvent.click(picker);
    const choices = await within(document.body).findByRole('listbox');
    await expect(choices).toHaveAccessibleName('기준 브랜치');
    await userEvent.click(within(choices).getByRole('option', { name: 'release' }));
    await waitFor(() => expect(picker).toHaveAttribute('aria-expanded', 'false'), {
      timeout: 10_000,
    });
    await expect(picker).toHaveTextContent('release');
    await userEvent.click(canvas.getByRole('button', { name: '워크트리 만들기' }));
    await expect(await canvas.findByRole('status')).toHaveTextContent('release');
    await waitFor(() => expect(document.querySelector('[role="listbox"]')).toBeNull());
    await expect(create).toHaveBeenCalledWith('release');
    const region = canvas.getByRole('region');
    await expect(region.scrollWidth).toBeLessThanOrEqual(region.clientWidth + 1);
  },
};
export const CopyPrLink: Story = {
  render: () => (
    <CopyTextButton label="Copy PR link" text="https://github.com/example/project/pull/17" />
  ),
  play: async ({ canvasElement }) => {
    const link = within(canvasElement).getByRole('button', { name: 'Copy PR link' });
    await userEvent.tab();
    await expect(link).toHaveFocus();
    await expect(link.getBoundingClientRect().width).toBeGreaterThanOrEqual(24);
    const tooltip = await within(document.body).findByRole('tooltip');
    await waitFor(
      () => {
        for (const element of [tooltip, ...tooltip.querySelectorAll('[style*="opacity"]')])
          expect(getComputedStyle(element).opacity).toBe('1');
      },
      { timeout: 10_000 },
    );
  },
};

const examplePatch = [
  'diff --git a/status.ts b/status.ts',
  'index 1234567..2345678 100644',
  '--- a/status.ts',
  '+++ b/status.ts',
  '@@ -1 +1 @@',
  '-export const state = "draft_value";',
  '+export const state = "released_value";',
  '',
].join('\n');
function ComparedPatch() {
  const t = useTranslations('Git.history');
  const [wrap, setWrap] = useState(true);
  return (
    <div className="w-96 max-w-full">
      <Button size="compact" variant="ghost" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
        {t('wrap')}
      </Button>
      <GitHistoryPatch patch={examplePatch} wrap={wrap} />
    </div>
  );
}
export const CommitPatch: Story = {
  render: () => <ComparedPatch />,
  play: async ({ canvasElement }) => {
    const bothLines = () => {
      const rendered = [...canvasElement.querySelectorAll('*')]
        .map((e) => e.shadowRoot?.textContent ?? '')
        .join('');
      expect(rendered).toContain('draft_value');
      expect(rendered).toContain('released_value');
    };
    await waitFor(bothLines, { timeout: 10_000 });
    const wrap = within(canvasElement).getByRole('button', { name: 'Wrap lines', pressed: true });
    await userEvent.click(wrap);
    await expect(wrap).toHaveAttribute('aria-pressed', 'false');
    await waitFor(bothLines, { timeout: 10_000 });
  },
};

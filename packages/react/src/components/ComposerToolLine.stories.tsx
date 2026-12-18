import type { ModelChoice } from '@corral/contracts';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { useRef, useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { usePlaybookText } from '../../../../apps/studio/src/workbench/playbook.ts';
import { AdvisorControl } from '../../../../apps/studio/src/workbench/session/composer/AdvisorControl.tsx';
import {
  ComposerCard,
  type SendTarget,
} from '../../../../apps/studio/src/workbench/session/composer/ComposerCard.tsx';
import {
  AttachMenu,
  RequestTools,
} from '../../../../apps/studio/src/workbench/session/composer/ComposerTools.tsx';
import { usePlaybookPicker } from '../../../../apps/studio/src/workbench/session/composer/PlaybookPicker.tsx';
import type { ProfileInfo } from '../../../../apps/studio/src/workbench/useModels.ts';
import { OverviewStoryRouter } from '../../../../apps/studio/src/workbench/widgets/OverviewWidgets.story-fixture.tsx';

// composer-flow.md "화면 틀" and "전송": shortcuts appear on demand. The model can shrink,
// but icon buttons keep their square and a chosen permission keeps its name.

const LONG = 'provider-a/reasoning-model-2026-10-preview-with-long-context-and-extended-thinking';

function profilesNamed(label: string): ProfileInfo[] {
  return [
    {
      profileId: 'first',
      label,
      modelId: 'model-a',
      available: true,
      reasoningCapabilities: { providerDefault: true, levels: ['low', 'medium', 'high'] },
    },
  ];
}

const target: SendTarget = {
  badge: null,
  meaning: 'Next request',
  menu: null,
  sendDisabled: false,
  send: () => {},
};

function ToolLine({
  width,
  name,
  playbook,
  policy,
}: {
  width: number;
  name: string;
  playbook?: string;
  policy?: 'accept_edits';
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [choice, setChoice] = useState<ModelChoice>({ modelProfile: 'first' });
  const profiles = profilesNamed(name);
  const book = usePlaybookText().builtinChoices[0];
  const picker = usePlaybookPicker({
    draft:
      playbook && book
        ? { kind: 'draft', content: { ...book.content, name: playbook } }
        : undefined,
    pinned: null,
    setDraft: fn(),
    disabled: false,
    returnTo: inputRef,
    onChoose: fn(),
    error: null,
  });
  return (
    <OverviewStoryRouter>
      <div style={{ width }} data-testid="column">
        <ComposerCard
          label="Request"
          placeholder="Ask"
          inputRef={inputRef}
          text={text}
          onText={setText}
          sendKey="enter"
          sendLabel="Send"
          target={target}
          menus={null}
          above={picker.chip}
          attach={
            <AttachMenu
              onAddReference={fn()}
              onPlaybook={picker.open}
              playbookDisabled={false}
              serverMode
              imagesDisabled={false}
              textDisabled={false}
              onAttachImages={fn()}
              onAttachText={fn()}
              onAttachMaterials={fn()}
            />
          }
          afterTarget={
            <>
              <AdvisorControl
                value={null}
                unknown={false}
                onRecheck={fn()}
                defaultModel="first"
                profiles={profiles}
                saving={false}
                disabled={false}
                problem={null}
                onChange={fn()}
              />
            </>
          }
          settings={
            <RequestTools
              projectId="demo"
              harnesses={null}
              intent="next"
              browserMode={false}
              externalAgents={false}
              choice={choice}
              profiles={profiles}
              busy={false}
              modelOpen={false}
              onModelOpenChange={() => {}}
              onChoiceChange={setChoice}
              permission={{
                sessionId: 'session',
                default: { mode: 'auto', source: 'builtin' },
                effective: { mode: policy ?? 'auto', source: policy ? 'conversation' : 'builtin' },
                mode: policy ?? 'auto',
                chosen: policy !== undefined,
                saving: false,
                unread: false,
                failed: false,
                dismissFailure: () => {},
                retry: () => {},
                reload: async () => {},
                choose: () => {},
                remembered: async () => policy ?? null,
              }}
              grantCount={0}
              onPermissionOpen={() => {}}
            />
          }
        />
      </div>
    </OverviewStoryRouter>
  );
}

const meta = {
  title: 'Composer/ToolLine',
  component: ToolLine,
  args: { width: 672, name: LONG },
} satisfies Meta<typeof ToolLine>;
export default meta;
type Story = StoryObj<typeof meta>;

function parts(canvasElement: HTMLElement) {
  const canvas = within(canvasElement);
  const model = canvas.getByRole('button', { name: /^Model(: .+)?$/ });
  return {
    attach: canvas.getByRole('button', { name: 'Attachments' }).getBoundingClientRect(),
    advisor: canvasElement.querySelector('[data-slot="composer-advisor"]')?.getBoundingClientRect(),
    model: model.getBoundingClientRect(),
    name: model.querySelector<HTMLElement>('[data-slot="model-picker-name"]'),
    send: canvas.getByRole('button', { name: 'Send' }),
  };
}

/** The keyboard shortcut never competes for space with the visible controls. */
function expectNeighboursHold(canvasElement: HTMLElement) {
  expect(window.matchMedia('(min-width: 40rem)').matches).toBe(true);
  const { attach, advisor, model, name, send } = parts(canvasElement);
  expect(attach.width).toBeCloseTo(attach.height, 0);
  expect(advisor?.width).toBeCloseTo(advisor?.height ?? 0, 0);
  expect(model.height).toBeLessThanOrEqual(attach.height);
  expect(name?.title).toBe(LONG);
  expect(name?.scrollWidth).toBeGreaterThan(name?.clientWidth ?? 0);
  expect(canvasElement).not.toHaveTextContent(/Enter|↵/);
  expect(send.getBoundingClientRect().top).toBeCloseTo(attach.top, 0);
  return { name };
}

export const LongNameWide: Story = {
  play: async ({ canvasElement }) => {
    expectNeighboursHold(canvasElement);
  },
};

const permissionSelect = (canvasElement: HTMLElement) =>
  [...canvasElement.querySelectorAll<HTMLElement>('[data-slot="select-trigger"]')].at(
    -1,
  ) as HTMLElement;
const lineEnd = (canvasElement: HTMLElement) =>
  canvasElement.querySelector('[class*="sm:overflow-x-clip"]')?.getBoundingClientRect().right ?? 0;
const drawn = (element: Element | null) => (element?.getBoundingClientRect().width ?? 0) > 0;

export const DefaultPolicyGivesItsNameFirst: Story = {
  args: { width: 400 },
  play: async ({ canvasElement }) => {
    const { name } = expectNeighboursHold(canvasElement);
    const permission = permissionSelect(canvasElement);
    expect(drawn(permission.querySelector('[data-policy-mark]'))).toBe(true);
    expect(permission.getBoundingClientRect().width).toBeCloseTo(28, 0);
    expect(permission.getBoundingClientRect().right).toBeLessThanOrEqual(
      lineEnd(canvasElement) + 0.5,
    );
    expect(name?.clientWidth ?? 0).toBeGreaterThan(64);
  },
};

export const ChosenPolicyKeepsItsName: Story = {
  args: { width: 400, policy: 'accept_edits' },
  play: async ({ canvasElement }) => {
    const { name } = expectNeighboursHold(canvasElement);
    const permission = permissionSelect(canvasElement);
    expect(permission.querySelector('[data-policy-mark]')).toBeNull();
    expect(permission).toHaveTextContent('Accept edits');
    expect(permission.scrollWidth).toBeLessThanOrEqual(permission.clientWidth + 1);
    expect(permission.getBoundingClientRect().right).toBeLessThanOrEqual(
      lineEnd(canvasElement) + 0.5,
    );
    const canvas = within(canvasElement);
    expect(canvas.queryByTestId('playbook-selection')).not.toBeInTheDocument();
    const attachments = canvas.getByRole('button', { name: 'Attachments' });
    attachments.focus();
    await userEvent.keyboard('{Enter}');
    const popup = within(canvasElement.ownerDocument.body);
    const menuItem = await popup.findByRole('menuitem', { name: /Playbooks/ });
    expect(menuItem).toBeVisible();
    expect(menuItem).toHaveTextContent('/playbook');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(menuItem).not.toBeInTheDocument());
    expect(attachments).toHaveFocus();
    canvas.getByRole('textbox', { name: 'Request' }).focus();
    await waitFor(() =>
      expect(popup.queryByRole('tooltip', { hidden: true })).not.toBeInTheDocument(),
    );
    expect(name?.clientWidth ?? 0).toBeLessThan(name?.scrollWidth ?? 0);
  },
};

export const ShortNameShowsTheHint: Story = {
  args: { name: 'Model A' },
  play: async ({ canvasElement }) => {
    const { attach, name, send } = parts(canvasElement);
    expect(attach.width).toBeCloseTo(attach.height, 0);
    expect(name?.scrollWidth).toBeLessThanOrEqual(name?.clientWidth ?? 0);
    expect(send).toBeDisabled();
    await userEvent.type(within(canvasElement).getByRole('textbox', { name: 'Request' }), 'Ask');
    expect(send).toBeEnabled();
    expect(send).toHaveAccessibleDescription('Next request');
    expect(canvasElement).not.toHaveTextContent(/Enter|↵/);
    await userEvent.hover(send);
    const tip = await within(canvasElement.ownerDocument.body).findByRole('tooltip');
    expect(tip).toHaveTextContent('Next request');
    await waitFor(() => expect(within(tip).getByText('Enter')).toBeVisible());
    await userEvent.unhover(send);
    await waitFor(() => expect(tip).not.toBeInTheDocument());
  },
};

export const ChipCutToAStub: Story = {
  args: { width: 282, policy: 'accept_edits', playbook: 'Release review' },
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole('button', { name: /^Model(: .+)?$/ });
    const permission = permissionSelect(canvasElement);
    // Both chosen, nothing folds: the chip's own marks give way before the permission is cut,
    expect(permission).toHaveTextContent('Accept edits');
    expect(permission.getBoundingClientRect().right).toBeLessThanOrEqual(
      lineEnd(canvasElement) + 0.5,
    );
    // and what the chip cannot fit is clipped at its own edge, never drawn over its neighbour.
    const bounds = trigger.getBoundingClientRect();
    const spills = [...trigger.children].some(
      (child) => child.getBoundingClientRect().right > bounds.right + 0.5,
    );
    if (spills) expect(getComputedStyle(trigger).overflowX).toMatch(/clip|hidden/);
    expect(spills).toBe(true);
  },
};

const PLAYBOOK =
  'Release review for the October branch with independent checks and follow-up changes';

// A 516px column gives the 464px left slot of a 632px conversation column in the app.
export const LongPlaybookAndModelNames: Story = {
  args: { width: 516, playbook: PLAYBOOK },
  play: async ({ canvasElement }) => {
    expect(window.matchMedia('(min-width: 40rem)').matches).toBe(true);
    const canvas = within(canvasElement);
    const slot = canvasElement
      .querySelector('[class*="sm:overflow-x-clip"]')
      ?.getBoundingClientRect() as DOMRect;
    const selects = [
      ...canvasElement.querySelectorAll<HTMLElement>('[data-slot="select-trigger"]'),
    ];

    const permission = (selects[selects.length - 1] as HTMLElement).getBoundingClientRect();
    // The permission select ends inside the line and nothing lies over it.
    expect(permission.right).toBeLessThanOrEqual(slot.right + 0.5);
    const atPermission = document.elementFromPoint(
      permission.left + permission.width / 2,
      permission.top + permission.height / 2,
    );
    expect(selects[selects.length - 1]?.contains(atPermission)).toBe(true);
    const book = canvas.getByTestId('playbook-selection');
    expect(book).toHaveAccessibleName(expect.stringContaining(PLAYBOOK));
    const column = canvas.getByTestId('column').getBoundingClientRect();
    expect(book.getBoundingClientRect().left).toBeGreaterThanOrEqual(column.left - 0.5);
    expect(book.getBoundingClientRect().right).toBeLessThanOrEqual(column.right + 0.5);
    expect(book.getBoundingClientRect().bottom).toBeLessThanOrEqual(permission.top);
    const label = within(book).getByText(PLAYBOOK);
    expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
    // The model chip still shows its marks.
    const model = canvas.getByRole('button', { name: /^Model(: .+)?$/ }).getBoundingClientRect();
    expect(model.width).toBeGreaterThanOrEqual(56);
    // One row.
    const attach = canvas.getByRole('button', { name: 'Attachments' }).getBoundingClientRect();
    for (const box of [model, permission])
      expect(box.top + box.height / 2).toBeCloseTo(attach.top + attach.height / 2, 0);
  },
};

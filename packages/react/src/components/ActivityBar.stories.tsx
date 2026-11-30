import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { AgentSteeringPlan, Elevated, Meter } from '../design-kit/index.ts';
import { ActivityBar, type ActivityBarProps, type ActivityBarRole } from './ActivityBar.tsx';
import { chipClass } from './chip.ts';

// The composer's activity bar in its five situations, inside the composer's one raised card as
// the session screen shows it: nothing running, one role at work, three roles at work, a request
// waiting while its card is off-screen, and a lost connection.

// The words crossfade on springs, and the a11y check runs after play: wait until nothing in the
// canvas is still fading.
async function settled(canvasElement: HTMLElement) {
  await waitFor(
    () => {
      for (const el of canvasElement.querySelectorAll('*')) {
        // A folded panel is hidden at rest, at its closed opacity.
        if (el.closest('[hidden]')) continue;
        expect(getComputedStyle(el).opacity).toBe('1');
      }
    },
    { timeout: 3000 },
  );
}

const started = Date.now() - 68_000;

function Card(props: ActivityBarProps) {
  const [open, setOpen] = useState(props.defaultOpen ?? false);
  return (
    <div className="mx-auto w-full max-w-[720px]">
      <Elevated offset={2} className="rounded-[var(--shape-panel-radius)] p-1">
        <ActivityBar {...props} open={open} onOpenChange={setOpen} />
        <div className="px-2.5 py-2 text-ui text-muted-foreground">Ask for the next change…</div>
      </Elevated>
    </div>
  );
}

const plan = (
  <AgentSteeringPlan
    labels={{ plan: 'Work plan' }}
    status="running"
    steps={[
      { id: 'read', title: 'Read the session store', status: 'done' },
      { id: 'fix', title: 'Fix the session lookup', status: 'active' },
      { id: 'test', title: 'Run the auth tests', status: 'pending' },
    ]}
    className="px-0 pb-0"
  />
);

const context = (
  <div className="flex items-center gap-3 text-caption text-muted-foreground">
    <span>Context</span>
    <Meter value={0.41} label="Context about 41%" className="w-24" />
    <span className="tabular-nums">41%</span>
  </div>
);

const contextEnd = (
  <span className="px-2 text-caption tabular-nums text-muted-foreground">about 41%</span>
);

const role = (change: Partial<ActivityBarRole> & Pick<ActivityBarRole, 'id' | 'name'>) =>
  ({
    glyph: 'running',
    tone: 'active',
    state: { text: 'Working', target: `execution:${change.id}` },
    stateShown: true,
    working: true,
    target: false,
    startedAt: started,
    onShow: fn(),
    onJoin: fn(),
    ...change,
  }) satisfies ActivityBarRole;

const meta = {
  title: 'Components/ActivityBar',
  component: Card,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing runs: the ended run's state, its plan and its changes; context at the right end. */
export const Idle: Story = {
  args: {
    line: {
      glyph: 'done',
      tone: 'success',
      state: { text: 'Completed', target: 'run:run_story' },
      parts: (
        <>
          <span className="tabular-nums">5/5 done</span>
          <span aria-hidden>·</span>
          <span>3 changes</span>
        </>
      ),
    },
    end: contextEnd,
    plan,
    context,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const toggle = canvas.getByRole('button', { name: 'Activity details' });
    // The closed line by keyboard: the toggle opens the panel above it, Escape folds it and
    // gives the focus back.
    await userEvent.tab();
    await expect(toggle).toHaveFocus();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.keyboard('{Enter}');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const panel = canvas.getByRole('region', { name: 'Activity details' });
    await waitFor(() => expect(panel).toBeVisible());
    // Once it has opened, the panel is above the line it opens from.
    await waitFor(() =>
      expect(panel.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        toggle.getBoundingClientRect().top + 1,
      ),
    );
    await userEvent.keyboard('{Escape}');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveFocus();
    await settled(canvasElement);
  },
};

/** One role at work: its activity and clock. */
export const OneRole: Story = {
  args: {
    line: {
      glyph: 'running',
      tone: 'active',
      text: 'Read file',
      parts: <span className="tabular-nums">1/3 done</span>,
      startedAt: started,
    },
    end: contextEnd,
    roles: [role({ id: 'exec_lead', name: 'Corral', activity: 'Read file', target: true })],
    plan,
    context,
    controls: { paused: false, onPause: fn(), onStop: fn() },
  },
  play: async ({ canvasElement }) => {
    await settled(canvasElement);
  },
};

const team = [
  role({ id: 'exec_research', name: 'Researcher', activity: 'Read documents' }),
  role({ id: 'exec_impl', name: 'Implementer', activity: 'Edit file', target: true }),
  role({
    id: 'exec_review',
    name: 'Reviewer',
    glyph: 'queued',
    tone: 'active',
    state: { text: 'Starting', target: 'execution:exec_review' },
    working: false,
    startedAt: undefined,
  }),
  role({
    id: 'exec_lead',
    name: 'Lead',
    glyph: 'waiting',
    tone: 'warning',
    state: { text: 'Waiting for you', target: 'execution:exec_lead' },
    working: false,
  }),
];

/** Three roles at work and the lead waiting, the panel open: each role's row, the plan and the run controls. */
export const ThreeRoles: Story = {
  args: {
    line: {
      glyph: 'running',
      tone: 'active',
      text: '3 roles working · Implementer: Edit file',
      parts: <span className="tabular-nums">1/3 done</span>,
      startedAt: started,
    },
    end: contextEnd,
    roles: team,
    plan,
    context,
    controls: { paused: false, onPause: fn(), onStop: fn() },
    defaultOpen: true,
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const panel = canvas.getByRole('region', { name: 'Activity details' });
    await waitFor(() => expect(panel).toBeVisible());
    // A working role's spinner says it works: no "Working" written on its row, though its name
    // still carries the state. A role in any other state writes it.
    const written = [...panel.querySelectorAll('[data-presence-label]')].map(
      (node) => node.textContent,
    );
    await expect(written).toEqual(['Starting', 'Waiting for you']);
    const researcher = panel.querySelector('[data-activity-role="exec_research"]');
    await expect(researcher?.querySelector('.sr-only')?.textContent).toBe('Working');
    // Joining a role is a button on its row, reached by keyboard; the target says it is one.
    const join = within(panel).getByRole('button', { name: 'Join Researcher' });
    join.focus();
    await userEvent.keyboard('{Enter}');
    await expect(args.roles?.[0]?.onJoin).toHaveBeenCalledOnce();
    await expect(within(panel).queryByRole('button', { name: 'Join Implementer' })).toBeNull();
    await expect(within(panel).getByText('Join target')).toBeVisible();
    within(panel).getByRole('button', { name: 'View Reviewer' }).focus();
    await userEvent.keyboard('{Enter}');
    await expect(args.roles?.[2]?.onShow).toHaveBeenCalledOnce();
    // Escape from inside the panel folds it and returns to the toggle.
    await userEvent.keyboard('{Escape}');
    const toggle = canvas.getByRole('button', { name: 'Activity details' });
    await expect(toggle).toHaveFocus();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await settled(canvasElement);
  },
};

/** The Overview opener at the line's right end, a chip like the Reins controls. */
const overviewEnd = (
  <button type="button" className={chipClass}>
    Overview
  </button>
);

/**
 * Open, the role rows saying everything: the line has nothing of its own, so the Reins controls
 * stand on it, and the panel keeps no row for them. Nothing is written in the input, so Stop is
 * Send's place, not here.
 */
export const ReinsOnTheLine: Story = {
  args: {
    line: { glyph: 'running', tone: 'active' },
    end: overviewEnd,
    roles: team.slice(0, 2),
    controls: { paused: false, onPause: fn() },
    defaultOpen: true,
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const panel = canvas.getByRole('region', { name: 'Activity details' });
    await waitFor(() => expect(panel).toBeVisible());
    const reins = canvas.getByRole('region', { name: 'Reins' });
    const toggle = canvas.getByRole('button', { name: 'Activity details' });
    // On the line, beside the toggle, not in the panel; as tall as the line holds it.
    await expect(panel.contains(reins)).toBe(false);
    await expect(toggle.parentElement?.contains(reins)).toBe(true);
    const line = toggle.parentElement as HTMLElement;
    await expect(line.getBoundingClientRect().height).toBe(32);
    const pause = within(reins).getByRole('button', { name: 'Pause' });
    await expect(within(reins).queryByRole('button', { name: 'Stop' })).toBeNull();
    // Plain chips: no border, no fill at rest.
    await expect(getComputedStyle(pause).borderTopWidth).toBe('0px');
    await expect(getComputedStyle(pause).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    await userEvent.click(pause);
    await expect(args.controls?.onPause).toHaveBeenCalledOnce();
    await settled(canvasElement);
  },
};

/**
 * Open while the line says something, with a message written in the input: the Reins controls
 * are the panel's last row, Stop among them, as Send's place is Send.
 */
export const ReinsInThePanel: Story = {
  args: {
    line: {
      glyph: 'running',
      tone: 'active',
      state: { text: 'Working', target: 'run:run_story' },
      parts: <span className="tabular-nums">1/3 done</span>,
    },
    end: overviewEnd,
    roles: team.slice(0, 2),
    controls: { paused: false, onPause: fn(), onStop: fn() },
    defaultOpen: true,
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const panel = canvas.getByRole('region', { name: 'Activity details' });
    await waitFor(() => expect(panel).toBeVisible());
    const reins = within(panel).getByRole('region', { name: 'Reins' });
    await expect(panel.lastElementChild).toBe(reins);
    const stop = within(reins).getByRole('button', { name: 'Stop' });
    const pause = within(reins).getByRole('button', { name: 'Pause' });
    await expect(getComputedStyle(stop).borderTopWidth).toBe('0px');
    // Stop in the destructive tone, Pause in the muted one.
    await expect(getComputedStyle(stop).color).not.toBe(getComputedStyle(pause).color);
    await userEvent.click(stop);
    await expect(args.controls?.onStop).toHaveBeenCalledOnce();
    await settled(canvasElement);
  },
};

/**
 * Pausing makes the line speak: the controls go to the panel and the focus goes with them, to
 * Resume in Pause's place; resuming quiets the line, and the focus comes back to Pause on it.
 */
function FocusFollows(props: ActivityBarProps) {
  const [paused, setPaused] = useState(false);
  return (
    <Card
      {...props}
      line={
        paused
          ? {
              glyph: 'queued',
              tone: 'neutral',
              state: { text: 'Paused', target: 'run:run_story' },
            }
          : { glyph: 'running', tone: 'active' }
      }
      controls={{ paused, onPause: () => setPaused(true), onResume: () => setPaused(false) }}
    />
  );
}

export const ReinsFocusFollows: Story = {
  args: {
    line: { glyph: 'running', tone: 'active' },
    end: overviewEnd,
    roles: team.slice(0, 1),
    defaultOpen: true,
  },
  render: (args) => <FocusFollows {...args} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const panel = canvas.getByRole('region', { name: 'Activity details' });
    await waitFor(() => expect(panel).toBeVisible());
    const pause = within(canvas.getByRole('region', { name: 'Reins' })).getByRole('button', {
      name: 'Pause',
    });
    await expect(panel.contains(pause)).toBe(false);
    pause.focus();
    await userEvent.keyboard('{Enter}');
    const resume = within(panel).getByRole('button', { name: 'Resume' });
    await expect(resume).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    const back = within(canvas.getByRole('region', { name: 'Reins' })).getByRole('button', {
      name: 'Pause',
    });
    await expect(panel.contains(back)).toBe(false);
    await expect(back).toHaveFocus();
    await settled(canvasElement);
  },
};

/** Paused, on the line: Resume in Pause's place. */
export const ReinsPausedOnTheLine: Story = {
  args: {
    line: { glyph: 'queued', tone: 'neutral' },
    end: overviewEnd,
    roles: team.slice(0, 1),
    controls: { paused: true, onPause: fn(), onResume: fn() },
    defaultOpen: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const reins = canvas.getByRole('region', { name: 'Reins' });
    await expect(within(reins).getByRole('button', { name: 'Resume' })).toBeVisible();
    await expect(within(reins).queryByRole('button', { name: 'Pause' })).toBeNull();
    await settled(canvasElement);
  },
};

const approve = fn();
const deny = fn();

/** A request waiting while its card is off-screen: what it waits for, decided by its buttons. */
export const AwaitingResponse: Story = {
  args: {
    line: {
      glyph: 'waiting',
      tone: 'warning',
      state: { text: 'Waiting for you', target: 'execution:exec_impl' },
      text: 'Implementer: Run command',
      approval: {
        subject: 'Run command',
        approveLabel: 'Allow once',
        denyLabel: 'Deny',
        onApprove: approve,
        onDeny: deny,
      },
    },
    end: contextEnd,
    roles: team,
    controls: { paused: false, onPause: fn(), onStop: fn() },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const toggle = canvas.getByRole('button', { name: 'Activity details' });
    // Enter on the line opens it; it never decides.
    toggle.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{Escape}');
    await expect(approve).not.toHaveBeenCalled();
    await expect(deny).not.toHaveBeenCalled();
    // The decision is its explicit button, and the focus returns to the line.
    await userEvent.click(canvas.getByRole('button', { name: 'Allow once · Run command' }));
    await expect(approve).toHaveBeenCalledOnce();
    await expect(toggle).toHaveFocus();
    await settled(canvasElement);
  },
};

/**
 * The same request on a narrow line, its command too long to show whole beside the buttons: the
 * line offers View alone, and the whole command is on the card View opens.
 */
export const AwaitingResponseCut: Story = {
  args: {
    line: {
      glyph: 'waiting',
      tone: 'warning',
      text: 'Run · pnpm --filter @corral/studio exec playwright test --config playwright.flow.config.ts',
      approval: {
        subject:
          'Run · pnpm --filter @corral/studio exec playwright test --config playwright.flow.config.ts',
        approveLabel: 'Allow once',
        denyLabel: 'Deny',
        onApprove: fn(),
        onDeny: fn(),
      },
      action: { label: 'View', onClick: fn() },
    },
    roles: team,
  },
  decorators: [
    (Story) => (
      <div className="w-[390px]">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'View' })).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Allow once/ })).toBeNull();
    await expect(canvas.queryByRole('button', { name: /^Deny/ })).toBeNull();
    await settled(canvasElement);
  },
};

/** The line with its run's state coming in beside the words, as when the run's row scrolls away. */
function StateComes(props: ActivityBarProps) {
  const [state, setState] = useState(false);
  const [next, setNext] = useState(false);
  const call = next ? 'Run · npm run lint' : 'Run · npm test';
  const line = props.line && {
    ...props.line,
    ...(state ? { state: { text: 'Waiting for you', target: 'run:run_story' as const } } : {}),
    text: call,
    ...(props.line.approval ? { approval: { ...props.line.approval, subject: call } } : {}),
  };
  return (
    <>
      <Card {...props} line={line} />
      <button type="button" onClick={() => setState((shown) => !shown)}>
        Run row scrolls
      </button>
      <button type="button" onClick={() => setNext(true)}>
        Next call
      </button>
    </>
  );
}

const comes = { approve: fn(), deny: fn() };

/**
 * The request whole beside its buttons, then the run's state comes in beside the words and cuts
 * them: the buttons leave at once, with nothing changed in the row's width, and come back once the
 * words are whole again.
 */
export const AwaitingResponseStateComes: Story = {
  render: (args) => <StateComes {...args} />,
  args: {
    line: {
      glyph: 'waiting',
      tone: 'warning',
      text: 'Run · npm test',
      approval: {
        subject: 'Run · npm test',
        approveLabel: 'Allow once',
        denyLabel: 'Deny',
        onApprove: comes.approve,
        onDeny: comes.deny,
      },
    },
    roles: team,
  },
  decorators: [
    (Story) => (
      <div className="w-[380px]">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const words = () => canvasElement.querySelector<HTMLElement>('[data-activity-text]');
    const cut = () => {
      const box = words();
      const inner = box?.firstElementChild?.getBoundingClientRect().width ?? 0;
      return inner > (box?.getBoundingClientRect().width ?? 0) + 0.5;
    };
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Allow once · Run · npm test' })).toBeVisible(),
    );
    await expect(cut()).toBe(false);
    await userEvent.click(canvas.getByRole('button', { name: 'Run row scrolls' }));
    await waitFor(() => expect(canvasElement.textContent).toContain('Waiting for you'));
    // Cut beside its buttons, the call is no longer decided on the line.
    await waitFor(() => expect(canvas.queryByRole('button', { name: /^Allow once/ })).toBeNull());
    await expect(canvas.queryByRole('button', { name: /^Deny/ })).toBeNull();
    // Whole again, they come back.
    await userEvent.click(canvas.getByRole('button', { name: 'Run row scrolls' }));
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Allow once · Run · npm test' })).toBeVisible(),
    );
    await expect(comes.approve).not.toHaveBeenCalled();
    // Only the words now on the line are its words: those fading out are not measured.
    await userEvent.click(canvas.getByRole('button', { name: 'Run row scrolls' }));
    await expect(canvasElement.querySelectorAll('[data-activity-text]')).toHaveLength(1);
    await waitFor(() => expect(canvas.queryByRole('button', { name: /^Allow once/ })).toBeNull());
    await userEvent.click(canvas.getByRole('button', { name: 'Run row scrolls' }));
    await waitFor(() =>
      expect(canvas.getByRole('button', { name: 'Allow once · Run · npm test' })).toBeEnabled(),
    );
    // The next call's words come in: its buttons take no press until they are in.
    await userEvent.click(canvas.getByRole('button', { name: 'Next call' }));
    const next = canvas.getByRole('button', { name: 'Allow once · Run · npm run lint' });
    await expect(next).toBeDisabled();
    await waitFor(() => expect(next).toBeEnabled());
    // A key held down repeats; its repeats press nothing on the bar (a real held key is pressed in
    // the flow's scene ④).
    for (const target of [
      canvas.getByRole('button', { name: 'Allow once · Run · npm run lint' }),
      canvas.getByRole('button', { name: 'Activity details' }),
    ])
      for (const key of ['Enter', ' ']) {
        const held = new KeyboardEvent('keydown', {
          key,
          repeat: true,
          bubbles: true,
          cancelable: true,
        });
        target.dispatchEvent(held);
        await expect(held.defaultPrevented).toBe(true);
        const first = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        target.dispatchEvent(first);
        await expect(first.defaultPrevented).toBe(false);
      }
    await settled(canvasElement);
  },
};

const retry = fn();

/** The connection is lost: the line says so, with its one way back. */
export const Disconnected: Story = {
  args: {
    line: {
      glyph: 'failed',
      tone: 'danger',
      text: 'Connection lost',
      warning: true,
      action: { label: 'Retry', onClick: retry },
    },
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // Nothing to fold out: no toggle, and the one action.
    await expect(canvas.queryByRole('button', { name: 'Activity details' })).toBeNull();
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }));
    await expect(retry).toHaveBeenCalledOnce();
    await settled(canvasElement);
  },
};

const openRun = fn();
/**
 * An ended run whose words need the room: a stopped run with an unconfirmed outcome, "Last run"
 * after it and the action to open the run. The words give way; the parts never run under the action.
 */
export const EndedWordsGiveWay: Story = {
  args: {
    line: {
      glyph: 'cancelled',
      tone: 'warning',
      state: { text: 'Cancelled', target: 'run:run_story' },
      text: 'A model request has an unconfirmed outcome · Some usage was not reported',
      warning: true,
      parts: <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">Last run</span>,
      action: { label: 'Open the run', onClick: openRun },
    },
    end: contextEnd,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await settled(canvasElement);
    const last = canvas.getByText('Last run').getBoundingClientRect();
    const action = canvas.getByRole('button', { name: 'Open the run' }).getBoundingClientRect();
    await expect(last.right).toBeLessThanOrEqual(action.left);
  },
};

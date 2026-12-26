# Session screen

Use these English handles on `/sessions/<id>` with the [walk skeleton](../SKILL.md#3-drive).
They cover a fresh conversation in mode (b) at 1280x800 with `--mock-delay 1500`.
Check the current `session-tasks` map before assigning a transition ID. A map
can still describe an earlier layout. Record any divergence you observe.

## Sub-features

- **Timeline** (`getByTestId('chat-timeline')`). Requests, work logs and replies.
  Rows are virtualized. Use [both scroll directions](../references/interactions.md#virtual-timelines)
  to check a long timeline.
- **Composer** (region `Request`). The multiline `Request` textbox, its accessible
  destination description and the send controls. Stop stays in the composer.
- **Activity bar** (`getByTestId('activity-bar')`). Run status, the queue when
  present, `Overview` and the disclosure for details and roles.
- **Panel** (region `Panel`). The `Panel tabs` tablist can contain `Trace`,
  `Results`, `Files` and `Changes`. Scope a tab's contents to its named tabpanel.

## How to get to it

On `/projects/default`, use the main area's `New conversation` button when visible.
In an empty project, wait for `project-request` and press Ctrl+Alt+N, as in
[the workbench helper](../../../../apps/studio/e2e/workbench.ts). Wait for a new
`/sessions/session_…` path and a visible `Request` textbox. This is
`conversation-idle`. The [setup snippet](../references/interactions.md#set-up-one-conversation)
provides `input`, `button`, `expect` and `readSession`.

- For `conversation-running`, send and wait for
  `[data-testid="activity-bar"][data-live]`. Act while the run is live.
- For `response-completed`, wait for
  `[data-testid="activity-bar"][data-run="succeeded"]:not([data-live])`.
- The simulated server can run a single Assistant. Count the active executions
  before choosing a stop scenario. Check mode (a) independently. A simulated
  turn does not establish how an unresponsive provider behaves.

## Handles

Use `const req = page.getByRole('region', { name: 'Request', exact: true })` and
`const bar = page.getByTestId('activity-bar')`.

### Send and follow up

| Transition | Do | Wait for |
|---|---|---|
| `conversation.send` | `await input.fill(text)`, then `await button(req, 'Send').click()` | The run becomes live and the submitted draft clears. |
| `run.succeeded` | Wait for the simulated agent. | The completed state above. In a one-request conversation, the timeline has a button matching `/^Work log · Assistant · Completed/`. |
| `run.join` | With follow-ups set to join, use `await expect(input).toHaveAccessibleDescription('Message the agent working on this request')` before filling and sending. | The follow-up appears in the timeline. In mode (b), match its saved `steer` entry to the original run ID. Check its delivery state separately. |

To queue a new request while the run is live, fill the box and press Alt+Enter.
Check the `Queued requests` region and the corresponding saved `queued` entry.
For queue actions and focus, use the [interaction checks](../references/interactions.md).

### See roles and stop a run

| Transition | Do | Wait for |
|---|---|---|
| `activity.expand` | Click the button in `bar` matching `/^Activity details/`. The name can include the queue count. | `aria-expanded="true"` on that button and the list named `Roles` inside `bar`. |
| `run.stop` | With one active execution, click `button(req, 'Stop')` when enabled. | `[data-testid="activity-bar"][data-run="cancelled"]:not([data-live])` and no confirmation dialog. A typed draft remains. |

Test both an empty box and a typed draft. Check exactly one Stop before
and after expanding activity. With a draft, Send appears to the left of Stop.
After a successful send, wait for the brief protection against a second click
to end by checking that Stop is enabled.

For several active executions, the [composer contract](../../../../docs/specs/features/composer-flow.md)
requires confirmation. Check `run.stop-ask` against the dialog `Stop this run?`.
Scope `Stop the run` (`stop-confirm.confirm`) and `Keep running`
(`stop-confirm.keep`) to that dialog. Verify the terminal state or a still-live
run as appropriate. This scenario needs its own fixture.

### Read a run record

For a completed request, open `Show or hide the panel` in the banner if
`aria-pressed` is false. In the empty panel, click the `Trace` button. Wait
for the selected `Trace` tab in `Panel tabs` and the `Run info` button in
the `Trace` tabpanel. Verify the selected request when several exist.

With open tabs, select the existing `Trace` tab or use the `Open in panel`
menu. See `openPanelTab` and `selectTraceRequest` in `apps/studio/e2e/workbench.ts`
for those paths. Opening the panel directly does not exercise the timeline's
`turn.open-run` action. Do not count a different entry point as that transition.

## Gotchas

- Scope repeated names to the correct region, especially `Trace`, `Results`
  and `New conversation`. A selected tab and a visible result reader answer
  different questions.
- Use the activity bar's `data-run` and `data-live` for run state. Sidebar
  animations can persist after completion. The bar also has screen-reader-only
  lines. Use the skeleton's `shown` for claims about visible text.
- For model or team selection, check available profiles and controls first.
  The isolated server has no real profiles. For files use a linked synthetic
  folder and account for virtualized tree rows.
- The workspace retains conversations between walks. A new browser context
  resets browser state only. Use a new scratch workspace for an empty sidebar.

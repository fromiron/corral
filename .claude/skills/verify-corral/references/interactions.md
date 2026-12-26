# Browser checks for stateful interactions

Choose the check that addresses the reported risk. Write down the starting state, the
action, the expected screen and the authoritative result before the walk. Use the
[walk skeleton](../SKILL.md#3-drive) with a fresh context and synthetic data.
Persistence, conflicts and lost replies require mode (b). Run Doctor first.
A fresh context still shares the server workspace. Let unrelated runs finish
before the next walk. A completion toast can cover a queue action. If that
happens, record the obstruction and retry with a quiet workspace.
Keep the original assertions in product tests. The walk provides separate evidence.

## Set up one conversation

Use these bindings in the skeleton's `try` block after bootstrap. The probes ship
with this skill and use Studio's existing Playwright installation.

```js
const { expect } = createRequire(env.REPO + '/apps/studio/package.json')('@playwright/test');
const { withWriteReply, timelineKeys, firstFeedback } =
  await import(env.REPO + '/.claude/skills/verify-corral/scripts/probes.mjs');
const button = (root, name) => root.getByRole('button', { name, exact: true });
const start = button(page.getByRole('main'), 'New conversation');
await expect(start.or(page.getByTestId('project-request')).first()).toBeVisible({ timeout: 20_000 });
if (await start.isVisible()) await start.click();
else await page.keyboard.press('Control+Alt+n');
await page.waitForURL(url => url.pathname.startsWith('/sessions/session_'));
const input = page.getByRole('textbox', { name: 'Request', exact: true });
await expect(input).toBeVisible();
const path = new URL(page.url()).pathname;
const readSession = async () => {
  const response = await page.request.get(origin + '/api/v1' + path, { timeout: 5000 });
  expect(response.ok()).toBe(true);
  return response.json();
};
```

Use `step` for the journey's transitions. The examples below are pieces to place
in `act` and `arrive`. Keep identifiers in memory for matching. Report counts and
outcomes. Include the injected fault, input method, environment and limitations
in the [run evidence](../SKILL.md#4-evidence).

## Two tabs editing the same version

Open `const peer = await context.newPage()`, then `await peer.goto(origin + path)`.
This shares the login and device settings. A new context models a different profile.
Close the second tab in `finally`.

1. On both tabs open the banner's button matching `/Actions for/` and the
   `Rename conversation` menu item. Fill the dialog textbox with a different
   synthetic name on each tab **before either saves**.
2. Save in the second tab. Wait for its dialog to close and poll the original
   session until its title is the second name.
3. Save in the first tab. Check the 409 on the matching PATCH, the competing
   name in the alert, the first draft in the textbox and the unchanged saved
   title. Only explicit `Replace title` may save the first draft.
4. When the question concerns parity, repeat from the other entry point with
   the same starting facts. Compare durable results as well as the dialogs.

## Lose a response at a known boundary

Use a new empty conversation. Watch the outgoing command IDs before sending.
The helper intercepts one exact local write, forwards it once, checks the real
status, then delivers or drops the reply. It removes its handler on failure.
Keep the action and inspection within 15 seconds to leave room before Studio's
30-second receipt timeout. The forwarded request has a 10-second timeout.

```js
const sent = [];
const failed = [];
const startsRun = r => r.method() === 'POST' && r.url() === origin + '/api/v1/runs';
page.on('request', r => {
  if (startsRun(r)) sent.push(r.postDataJSON().commandId);
});
page.on('requestfailed', r => {
  if (startsRun(r)) failed.push(r.failure()?.errorText);
});
await input.fill('Synthetic request');
await expect(button(page.getByRole('region', { name: 'Request', exact: true }), 'Send')).toBeEnabled();
await withWriteReply(page, { method: 'POST', path: '/api/v1/runs', status: 201, drop: true },
  () => input.press('Enter'));
const retry = button(page.getByTestId('refusal'), 'Check request');
await expect(retry).toBeVisible();
await page.reload();
await expect(retry).toBeVisible();
await expect(input).toHaveValue('Synthetic request');
expect(sent).toHaveLength(1);
await retry.click();
await expect(input).toHaveValue('');
await expect(retry).toBeHidden();
await expect.poll(async () => (await readSession()).entries.length).toBe(1);
expect(failed).toEqual(['net::ERR_FAILED']);
expect(sent).toHaveLength(1);
expect(sent[0]).toBeTruthy();
expect((await readSession()).entries[0]).toMatchObject({
  commandId: sent[0], intent: 'next', state: 'started',
});
```

Check the single expected Chromium `net::ERR_FAILED` against the intercepted
request. Account for any other errors. To test a loss **before** sending, use
a separate walk and abort the matching POST before any `route.fetch()`. Verify
zero effects before retry. The receipt lookup for the original command can
return 404. Match the method, path and ID, then verify the next POST reuses
the ID and creates exactly one entry. A definitive conflict needs its own
walk. For a refused withdrawal check that confirmation ends and the draft
remains.
Never call `route.continue()` after `route.fetch()`. That sends a second write.

## Leave while a save is pending

With follow-ups set to join, send a request. Wait for the input's accessible
description `Message the agent working on this request`, then queue a second
message with Alt+Enter. Wait for the move button to be enabled and type a new
draft. Keep the run active long enough to observe the move.

```js
const entry = (await readSession()).entries.find(item => item.state === 'queued');
expect(entry).toBeDefined();
const sidebar = page.getByTestId('app-sidebar');
const move = page.getByRole('button', { name: /^Move queued request to draft:/ });
await withWriteReply(page, {
  method: 'PATCH', path: '/api/v1' + path + '/entries/' + entry.entryId, status: 200,
}, () => move.click(), async () => {
  await sidebar.getByRole('link', { name: 'New conversation', exact: true }).click();
  await page.waitForURL(u => u.pathname.startsWith('/sessions/session_') && u.pathname !== path);
  await expect(input).toHaveValue('');
  await input.fill('Other draft');
});
```

The inspection callback runs after the server replies and before the browser
receives the result. Do not wait inside it for UI that depends on that result.
Check the original entry's dismissal reason `edited`. Return via the sidebar
link for the original path. Check both draft fragments exactly once, the absence
of the move button and the other conversation's unchanged draft on a second visit.
For a rejected operation check which conversation displays the error.
A different pathname alone can be the intermediate project page.

## Overlay focus

- **Queue and Overview.** With one message queued, press Enter on the toggle
  matching `/1 message queued/` in the `Queued requests` region. Check
  `aria-expanded="true"`. Open `Overview`. Locate `session-summary-popup`
  from the page since it renders in a portal. Check focus inside the popup
  and the queue still expanded. Escape closes the popup and returns focus to
  Overview. Escape **from a queue action** folds the queue and focuses its toggle.
- **Nested detail.** If the context percentage is available, open it. Escape
  returns from context detail to Overview, then closes Overview. Check focus
  on the original percentage button and verify that the queue stayed open.
  A simulated run without measured context cannot exercise this branch.
- **Dialogs.** Check initial focus, Tab containment and Escape. On cancel,
  focus should return to the original control. For a transient menu item,
  check the surviving menu trigger. For a removal that unmounts
  its trigger, check the surviving focus target after the save succeeds.
  Test a failed save separately for retained input, focus and an error.
  Assert `toBeFocused()` on the actual control. A visible focus ring alone
  cannot identify the focused element.

## Virtual timelines

Use a completed, stable fixture. Read the expected keys from the session before
the walk. The example assumes one chat row per saved request, with no grouped
items or system rows. For meetings use the meeting view's answers and
`data-meeting-answer` keys of the form `roundId:participantId`. Follow the
recorded speaking order if order matters. The roster order can differ.

```js
const expected = (await readSession()).entries.map(entry => entry.entryId);
const list = page.getByTestId('chat-timeline');
expect(expected.length).toBeGreaterThan(0);
await expect(list.locator('[data-chat-item]').last()).toHaveAttribute('data-chat-item', expected.at(-1));
for (const direction of ['up', 'down']) {
  const seen = await timelineKeys(list, 'data-chat-item', direction);
  expect(seen.toSorted()).toEqual(expected.toSorted());
}
expect((await readSession()).entries.map(entry => entry.entryId)).toEqual(expected);
```

Start at the end. Count visible keys once per direction. Mounted rows outside
the viewport do not count. The helper moves half a viewport to overlap samples
and stops at an edge or a step limit (80 samples by default, about 40 viewports). Inspect a missed key for occlusion,
a nested scroller, a moving data set or an exhausted limit before declaring
data loss. Matching keys alone says nothing about text, order or spacing.

## First visible feedback

Use a foreground tab and an enabled Send button. Choose a visible state change
caused by the action, absent before input. Send becoming disabled is an early
cue. The Stop button, a server receipt and a completed answer are later events.

```js
await input.fill('Synthetic timing sample');
const send = button(page, 'Send');
await expect(send).toBeEnabled();
const marker = '[data-testid="chat-composer"] button[aria-label="Send"]:disabled';
const elapsedMs = await firstFeedback(input, marker, 'Enter');
// In a separate ready state, use firstFeedback(send, marker) for a click.
```

The probe listens for the real input event in the page, waits for a visible
marker on an animation frame, then reads the next frame's timestamp. This
estimates the first paint opportunity. It cannot measure physical display
latency. Check that the control's appearance really changes. A missing marker
is an unmeasured sample. Investigate and report it.

Keep warm-ups separate. Give the sample count, input method, marker, viewport,
locale, motion setting and build type. Compare like conditions and report slow
samples too. Use the [product target](../../../../docs/specs/product-contract.md)
for first feedback, and a separate production build for performance claims.

import type { Page } from '@playwright/test';
import en from '../../../packages/react/src/messages/en.json' with { type: 'json' };

type MeetingWords = Pick<typeof en, 'Meetings' | 'MeetingBoard'>;

/** The decisions of a meeting: beside its conversation, wide, or over it on a narrow screen. */
export const decisionPanel = (page: Page) => page.locator('[data-decision-panel]');
export const meetingStage = (page: Page) => page.locator('[data-meeting-stage]');
/** The top bar's way back to a closed panel. */
export const decisionStrip = (page: Page) => page.locator('[data-decision-strip]');
export const lane = (page: Page, name: 'work' | 'decide' | 'verify' | 'settled' | 'agreed') =>
  decisionPanel(page).locator(`[data-decision-lane="${name}"]`);

/** Asks the secretary for minutes, from the open panel's menu. */
export async function takeNotes(page: Page, m: MeetingWords = en) {
  await decisionPanel(page)
    .getByRole('button', { name: m.MeetingBoard.panelActions, exact: true })
    .click();
  await page.getByRole('menuitem', { name: m.MeetingBoard.noteNow, exact: true }).click();
}

/** The composer's "who answers" button, by what it says now. */
export const recipients = (page: Page, said: string) =>
  page.getByRole('button', { name: `To: ${said}`, exact: true });

export async function chooseRecipients(page: Page, choice: string) {
  await page.locator('[data-recipients]').click();
  await page.getByRole('menuitemcheckbox', { name: choice, exact: true }).click();
  await page.keyboard.press('Escape');
}

/** A participant looking over the message box: a press chooses or releases them. */
export const pet = (page: Page, name: string) =>
  page
    .getByRole('toolbar', { name: en.Meetings.recipients.pick, exact: true })
    .getByRole('button', { name: new RegExp(`^${name.replace(/[()]/g, '\\$&')}(,|$)`) });

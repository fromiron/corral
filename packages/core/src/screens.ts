import { ReplayScreensArgs, type ScreenProposal, ShowScreensArgs } from '@corral/contracts';
import { redactCredentials } from './redact.ts';

function containsCredentials(value: unknown): boolean {
  if (typeof value === 'string') return redactCredentials(value) !== value;
  return (
    value !== null && typeof value === 'object' && Object.values(value).some(containsCredentials)
  );
}

function sensitive(report: { screens: ScreenProposal[] }) {
  return (
    containsCredentials(report) ||
    report.screens.some(({ route }) => containsCredentials(decodeURIComponent(route)))
  );
}

export function validatedReplayScreens(value: unknown) {
  const result = ReplayScreensArgs.safeParse(value);
  return result.success && !sensitive(result.data) ? result.data : undefined;
}

export function parseScreenReport(value: unknown): ShowScreensArgs | string {
  const result = ShowScreensArgs.safeParse(value);
  if (!result.success) {
    const field = result.error.issues[0]?.path.join('.') || 'screens';
    return `Invalid show_screens field ${field}. Use 1–3 local paths without queries or fragments, up to 5 exact role/name actions per screen, focus up to 120 characters, reason up to 160 and changed repository-relative files. Omit selectors and execution settings.`;
  }
  if (sensitive(result.data))
    return 'Remove credentials from all show_screens fields, including encoded paths and action values.';
  return result.data;
}

export function validatedScreenReport(value: unknown): ShowScreensArgs | undefined {
  const report = parseScreenReport(value);
  return typeof report === 'string' ? undefined : report;
}

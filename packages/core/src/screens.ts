import {
  ReplayScreensArgs,
  type ScreenProposal,
  ShowScreensArgs,
  type ToolProposal,
} from '@corral/contracts';
import { redactCredentials } from './redact.ts';

function containsCredentials(value: unknown): boolean {
  if (typeof value === 'string') return redactCredentials(value) !== value;
  return (
    value !== null && typeof value === 'object' && Object.values(value).some(containsCredentials)
  );
}

function sensitive(report: { screens?: ScreenProposal[] | undefined }) {
  return (
    containsCredentials(report) ||
    report.screens?.some(({ route }) => containsCredentials(decodeURIComponent(route)))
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
    return `Invalid show_screens field ${field}. Send either screens or noVisibleChange with a one-line reason up to 160 characters. For screens use 1–3 local paths without queries or fragments, up to 5 exact role/name actions per screen, focus up to 120 characters, reason up to 160 and changed repository-relative files. Omit selectors. Optional launch goes with screens and accepts a single-line command, cwd, installCommand and dependencyFiles at the top level.`;
  }
  if (sensitive(result.data))
    return 'Remove credentials from all show_screens fields, including encoded paths and action values.';
  return result.data;
}

export function validatedScreenReport(value: unknown): ShowScreensArgs | undefined {
  const report = parseScreenReport(value);
  return typeof report === 'string' ? undefined : report;
}

export const SCREEN_REMINDER =
  'Optional: if your edits change what a person sees, in any language or framework, call show_screens before your final reply. Choose the screens, steps and moment that show it best. If you expect no visible change, you may send noVisibleChange with a short reason. Combine the call with other tool calls when you can.';

const editTools = new Set([
  'edit',
  'write',
  'edit_hashline',
  'write_file',
  'delete_file',
  'move_file',
]);

export function editedFiles(
  { name }: ToolProposal,
  result: Record<string, unknown>,
  commandEdited: (operationId: string) => boolean,
) {
  if (editTools.has(name)) return result.applied !== false;
  return (
    name === 'run_command' &&
    result.state === 'completed' &&
    result.exitCode === 0 &&
    typeof result.operationId === 'string' &&
    commandEdited(result.operationId)
  );
}

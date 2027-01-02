import {
  ReplayScreensArgs,
  type ScreenProposal,
  ShowScreensArgs,
  type ToolProposal,
} from '@corral/contracts';
import { briefIssue } from './brief-plan.ts';
import { utf8Bytes } from './pr-block.ts';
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

const REPORT_BYTES = 15_000;

export function parseScreenReport(
  value: unknown,
): { report: ShowScreensArgs; briefIssue?: string } | string {
  let result = ShowScreensArgs.safeParse(value);
  let issue = result.success ? briefIssue(result.data) : undefined;
  const field = result.error?.issues[0]?.path.join('.') || 'screens';
  if ((!result.success || issue) && value && typeof value === 'object' && 'brief' in value) {
    issue ??= `Check the field ${field.startsWith('brief') ? field : 'brief'}.`;
    const { brief: _, ...rest } = value;
    result = ShowScreensArgs.safeParse(rest);
    if (!result.success && !('screens' in rest) && !('noVisibleChange' in rest))
      return `Invalid show_screens brief. ${issue}`;
  }
  if (!result.success)
    return `Invalid show_screens field ${field}. Send screens, noVisibleChange with a one-line reason up to 160 characters, or a brief. Never send screens and noVisibleChange together. For screens use 1–3 local paths without queries or fragments, up to 5 exact role/name actions per screen, focus up to 120 characters, reason up to 160 and changed repository-relative files. Omit selectors. Optional launch goes with screens and accepts a single-line command, cwd, installCommand and dependencyFiles at the top level.`;
  if (sensitive(result.data))
    return 'Remove credentials from all show_screens fields, including encoded paths and action values.';
  if ((issue || result.data.brief) && utf8Bytes(JSON.stringify(value)) > REPORT_BYTES)
    return `Shorten the brief. The whole report must stay under ${REPORT_BYTES} bytes.`;
  return { report: result.data, ...(issue ? { briefIssue: issue } : {}) };
}

export function validatedScreenReport(value: unknown): ShowScreensArgs | undefined {
  const parsed = parseScreenReport(value);
  return typeof parsed === 'string' ? undefined : parsed.report;
}

export function briefFeedback(value: unknown) {
  const parsed = parseScreenReport(value);
  return typeof parsed === 'string' || !parsed.briefIssue
    ? {}
    : {
        briefNotUsed: `${parsed.briefIssue} The rest of the report was kept. Send the whole report again with a corrected brief if you want it shown.`,
      };
}

export const SCREEN_REMINDER =
  'Optional: before your final reply, help the person see what your edits changed by calling show_screens. If a person can see the change, in any language or framework, choose the screens, steps and moment that show it best. Set focusTarget to the accessible role and name of the changed element. Inspect observed images and correct a missed target by resending the full report. Deferred screens are pending. If the tool takes a brief, use it to arrange those screens, exact before and after values, code or a diagram around the main point. A change without a screen can use a brief alone. If you expect no visible change, you may send noVisibleChange with a short reason. Combine the call with other tool calls when you can.';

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

import { z } from 'zod';
import { ResourcePath } from './harness.ts';

function localRoute(route: string) {
  if (
    /^\/iframe\.html\?id=[a-z0-9]+(?:-[a-z0-9]+)*--[a-z0-9]+(?:-[a-z0-9]+)*&viewMode=story$/.test(
      route,
    )
  )
    return true;
  if (!route.startsWith('/') || route.startsWith('//') || /\s|%2f|%5c/i.test(route)) return false;
  try {
    const path = decodeURIComponent(route);
    return !/[\\?#\p{Cc}\p{Cs}]|%[\da-f]{2}|\/\.{1,2}(?:\/|$)/iu.test(path);
  } catch {
    return false;
  }
}

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0 && !/[\p{Cc}\p{Cs}]/u.test(value));

const proposalTarget = {
  role: z.enum([
    'button',
    'link',
    'checkbox',
    'radio',
    'tab',
    'textbox',
    'searchbox',
    'combobox',
    'option',
    'menuitem',
    'switch',
    'spinbutton',
    'slider',
    'dialog',
    'heading',
  ]),
  name: text(160),
};

const observedTarget = {
  role: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/),
  name: text(160),
};

function actions<T extends typeof proposalTarget | typeof observedTarget>(target: T) {
  return z.union([
    z.strictObject({ kind: z.enum(['click', 'hover']), ...target }),
    z.strictObject({
      kind: z.enum(['fill', 'select']),
      ...target,
      value: z
        .string()
        .max(80)
        .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value)),
    }),
    z.strictObject({
      kind: z.literal('press'),
      ...target,
      key: z.enum([
        'Enter',
        'Escape',
        'Tab',
        'Space',
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'Home',
        'End',
        'PageUp',
        'PageDown',
      ]),
    }),
  ]);
}
export const ScreenAction = actions(observedTarget);
export type ScreenAction = z.infer<typeof ScreenAction>;

export const ScreenProposal = z.strictObject({
  route: z.string().min(1).max(2048).refine(localRoute),
  focusTarget: z.strictObject(observedTarget).optional(),
  actions: z.array(ScreenAction).max(8).optional(),
  ready: z.union([z.strictObject({ text: text(160) }), z.strictObject(observedTarget)]).optional(),
  focus: text(120),
  reason: text(160),
  files: z.array(ResourcePath),
});
export type ScreenProposal = z.infer<typeof ScreenProposal>;

export const ReplayScreensArgs = z.strictObject({ screens: z.array(ScreenProposal).min(1).max(3) });
const proposed = ScreenProposal.extend({
  focusTarget: z.strictObject(proposalTarget).optional(),
  actions: z.array(actions(proposalTarget)).max(5).optional(),
  ready: z.union([z.strictObject({ text: text(160) }), z.strictObject(proposalTarget)]).optional(),
});
export const NoVisibleChange = text(160);
const command = text(2000).refine(
  (line) => line === line.trim() && !/[\p{Cf}\p{Zl}\p{Zp}]/u.test(line),
);
export const CaptureLaunch = z.strictObject({
  command,
  cwd: z.union([z.literal('.'), ResourcePath]).optional(),
  installCommand: command.optional(),
  dependencyFiles: z.array(ResourcePath).min(1).max(32).optional(),
});
export type CaptureLaunch = z.infer<typeof CaptureLaunch>;
const prose = text(600);
const caption = text(160);
const BlockId = z.string().regex(/^[a-zA-Z][\w-]{0,31}$/);
const block = {
  id: BlockId,
  caption: caption.optional(),
  emphasis: z.enum(['strong', 'quiet']).optional(),
};
const side = z.enum(['base', 'head']);
const change = z.enum(['added', 'removed', 'changed', 'unchanged']);
const nodeId = z.string().min(1).max(40);
export const BriefPlanBlock = z.union([
  z.strictObject({
    ...block,
    kind: z.literal('screen'),
    screen: z.int().min(1).max(3),
    view: z.enum(['change', 'compare', 'before', 'after']).optional(),
    viewport: text(40).optional(),
    fallback: BlockId.optional(),
  }),
  z.strictObject({
    ...block,
    kind: z.literal('values'),
    rows: z
      .array(
        z.strictObject({
          label: text(80),
          before: caption.optional(),
          after: caption.optional(),
          path: ResourcePath.optional(),
        }),
      )
      .min(1)
      .max(8),
  }),
  z.strictObject({
    ...block,
    kind: z.literal('code'),
    path: ResourcePath,
    line: z.int().positive().optional(),
    side: side.optional(),
  }),
  z.strictObject({
    ...block,
    kind: z.literal('diagram'),
    view: z.enum(['flow', 'architecture']).optional(),
    nodes: z
      .array(
        z.strictObject({ nodeId, label: text(120), beforeLabel: text(120).optional(), change }),
      )
      .min(1)
      .max(16),
    edges: z
      .array(
        z.strictObject({
          from: nodeId,
          to: nodeId,
          change: change.optional(),
          label: text(120).optional(),
          beforeLabel: text(120).optional(),
        }),
      )
      .max(24),
    fileBindings: z
      .array(
        z.strictObject({
          nodeId,
          path: ResourcePath,
          line: z.int().positive().optional(),
          side: side.optional(),
        }),
      )
      .max(16)
      .optional(),
  }),
  z.strictObject({ ...block, kind: z.literal('text'), text: prose }),
]);
export type BriefPlanBlock = z.infer<typeof BriefPlanBlock>;
export const BriefPlan = z.strictObject({
  title: caption,
  summary: prose.optional(),
  sections: z
    .array(
      z.strictObject({
        title: text(120).optional(),
        text: prose.optional(),
        grid: z
          .array(z.string().regex(/^[\w .-]{1,400}$/))
          .min(1)
          .max(8)
          .optional(),
        blocks: z.array(BriefPlanBlock).min(1).max(8),
      }),
    )
    .min(1)
    .max(6),
});
export type BriefPlan = z.infer<typeof BriefPlan>;

const report = z.strictObject({
  screens: z.array(proposed).min(1).max(3).optional(),
  launch: CaptureLaunch.optional(),
  noVisibleChange: NoVisibleChange.optional(),
  brief: BriefPlan.optional(),
});
type Report = z.infer<typeof report>;
const complete = ({ screens, noVisibleChange, brief, launch }: Report) =>
  !(screens && noVisibleChange !== undefined) &&
  !!(screens || noVisibleChange !== undefined || brief) &&
  (!launch || !!screens);
export const ShowScreensArgs = report.refine(complete);
export type ShowScreensArgs = z.infer<typeof ShowScreensArgs>;

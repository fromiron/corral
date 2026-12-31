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

const target = {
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

export const ScreenAction = z.union([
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
export type ScreenAction = z.infer<typeof ScreenAction>;

export const ScreenProposal = z.strictObject({
  route: z.string().min(1).max(2048).refine(localRoute),
  actions: z.array(ScreenAction).max(5).optional(),
  ready: z.union([z.strictObject({ text: text(160) }), z.strictObject(target)]).optional(),
  focus: text(120),
  reason: text(160),
  files: z.array(ResourcePath),
});
export type ScreenProposal = z.infer<typeof ScreenProposal>;

export const NoVisibleChange = text(160);

export const ShowScreensArgs = z
  .strictObject({
    screens: z.array(ScreenProposal).min(1).max(3).optional(),
    noVisibleChange: NoVisibleChange.optional(),
  })
  .refine((report) => (report.screens === undefined) !== (report.noVisibleChange === undefined));
export type ShowScreensArgs = z.infer<typeof ShowScreensArgs>;

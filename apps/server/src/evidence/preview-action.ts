import { BROWSER_TOOLS } from '@corral/adapter-pi';
import { redactCredentials } from '@corral/core';

const TARGET_LIMIT = 80;

function shown(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text || /\p{Cc}/u.test(text) || redactCredentials(text) !== text) return undefined;
  return text.length > TARGET_LIMIT ? `${text.slice(0, TARGET_LIMIT - 1)}…` : text;
}

function path(value: unknown) {
  return typeof value === 'string'
    ? shown(URL.parse(value, 'http://preview.invalid')?.pathname)
    : undefined;
}

export function previewAction(argsJson: string): { action: string; target?: string } | null {
  let call: { tool?: unknown; args?: Record<string, unknown>; expectedEpoch?: unknown };
  try {
    call = JSON.parse(argsJson);
  } catch {
    return null;
  }
  const { tool, expectedEpoch } = call;
  if (typeof tool !== 'string' || !BROWSER_TOOLS.has(tool)) return null;
  const args = call.args ?? {};
  const target =
    typeof expectedEpoch === 'number' && expectedEpoch > 0
      ? undefined
      : tool === 'browser_navigate'
        ? path(args.url)
        : tool === 'browser_press_key'
          ? typeof args.key === 'string' && /^(?:[A-Z]\w+\+)*[A-Z]\w+$/.test(args.key)
            ? args.key
            : undefined
          : tool === 'browser_resize'
            ? Number.isInteger(args.width) && Number.isInteger(args.height)
              ? `${args.width}×${args.height}`
              : undefined
            : tool === 'browser_verify_text_visible'
              ? shown(args.text)
              : shown(args.element ?? args.accessibleName);
  return { action: tool, ...(target ? { target } : {}) };
}

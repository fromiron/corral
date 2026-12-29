export type FocusRegion = 'sidebar' | 'conversation' | 'composer' | 'panel' | 'dock' | 'page';

const ORDER: readonly FocusRegion[] = ['sidebar', 'conversation', 'composer', 'panel', 'dock'];
const ROOT: Record<FocusRegion, string> = {
  sidebar: '[data-focus-region="sidebar"]',
  conversation: '[data-focus-region="conversation"]',
  composer: '[data-focus-region="composer"]',
  panel: '[data-slot="side-panel-side"]',
  dock: '[data-slot="side-panel-bottom"]',
  page: '[data-focus-region="page"]',
};
const ANY_ROOT = Object.values(ROOT).join(', ');
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const DIALOG = 'dialog[open], [role="dialog"], [role="alertdialog"]';
const OPEN_LAYER = `${DIALOG}, [role="menu"], [role="listbox"]:not([data-inline-listbox])`;

export function blockingDialogOpen() {
  return [...document.querySelectorAll(DIALOG)].some(
    (element) =>
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      element.getAttribute('aria-modal') !== 'false',
  );
}
const WAITING = '[data-pending-tray]';

type Seen = (element: Element) => boolean;

const onScreen: Seen = (element) => {
  if (element.closest('[inert], [hidden]')) return false;
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.right > 0 && box.left < window.innerWidth;
};

let lastInConversation: HTMLElement | null = null;

if (typeof document !== 'undefined')
  document.addEventListener('focusin', (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && target.closest(ROOT.conversation))
      lastInConversation = target;
  });

const first = (root: Element, selector: string, seen: Seen) =>
  [...root.querySelectorAll<HTMLElement>(selector)].find(seen) ?? null;

const control = (root: Element, seen: Seen) =>
  [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].find(
    (element) => element.getAttribute('role') !== 'separator' && seen(element),
  ) ?? null;

function landing(region: FocusRegion, root: HTMLElement, seen: Seen): HTMLElement | null {
  switch (region) {
    case 'sidebar':
      return (
        first(root, '[data-session-row] a[tabindex="0"]', seen) ??
        first(root, 'a[aria-current="page"]', seen) ??
        control(root, seen)
      );
    case 'conversation': {
      const turns = [...root.querySelectorAll<HTMLElement>('[data-chat-item]')];
      if (!turns.length) return null;
      const last = lastInConversation?.isConnected ? lastInConversation : null;
      const waiting = first(root, WAITING, seen);
      if (waiting) return last && waiting.contains(last) ? last : waiting;
      if (last && root.contains(last)) return last;
      return turns.find((turn) => turn.dataset.latest !== undefined) ?? turns.at(-1) ?? null;
    }
    case 'composer':
      return first(root, '[data-composer-input]:not([disabled])', seen);
    case 'panel':
    case 'dock':
      return first(root, '[role="tab"][aria-selected="true"]', seen) ?? control(root, seen);
    case 'page': {
      const main = first(root, 'main', seen);
      return (main && control(main, seen)) ?? control(root, seen);
    }
  }
}

interface Stop {
  region: FocusRegion;
  root: HTMLElement;
  target: HTMLElement;
}

function stops(seen: Seen): Stop[] {
  const found = ORDER.flatMap((region): Stop[] => {
    const root = first(document.body, ROOT[region], seen);
    const target = root && landing(region, root, seen);
    return root && target ? [{ region, root, target }] : [];
  });
  if (found.some((stop) => stop.region !== 'sidebar')) return found;
  const page = first(document.body, ROOT.page, seen);
  const target = page && landing('page', page, seen);
  return page && target ? [...found, { region: 'page', root: page, target }] : found;
}

function land(target: HTMLElement) {
  if (!target.matches(FOCUSABLE) && !target.hasAttribute('tabindex')) target.tabIndex = -1;
  if (!target.matches(WAITING)) return target.focus();
  target.scrollIntoView?.({ block: 'nearest' });
  target.focus({ preventScroll: true });
}

export function regionOf(element: Element | null): FocusRegion | null {
  const root = element?.closest(ANY_ROOT);
  return (Object.keys(ROOT) as FocusRegion[]).find((region) => root?.matches(ROOT[region])) ?? null;
}

export function focusRegion(region: FocusRegion, seen: Seen = onScreen): boolean {
  const stop = stops(seen).find((item) => item.region === region);
  if (!stop) return false;
  land(stop.target);
  return stop.root.contains(document.activeElement);
}

const SETTLED_FRAMES = 20;

export function holdRegion(region: FocusRegion, arrived: () => boolean, frames = 180) {
  let left = frames;
  let steady = 0;
  const attempt = () => {
    const at = regionOf(document.activeElement);
    if (at && at !== region) return;
    if (arrived()) {
      const target = stops(onScreen).find((stop) => stop.region === region)?.target;
      if (target && target === document.activeElement) steady += 1;
      else {
        steady = 0;
        if (target) land(target);
      }
    }
    if (steady >= SETTLED_FRAMES) return;
    if (--left > 0) requestAnimationFrame(attempt);
    else if (regionOf(document.activeElement) !== region) focusRegion('composer');
  };
  requestAnimationFrame(attempt);
}

export function cycleRegion(step: 1 | -1, seen: Seen = onScreen): boolean {
  if ([...document.querySelectorAll(OPEN_LAYER)].some(seen)) return false;
  const all = stops(seen);
  const at = all.findIndex(
    (stop) =>
      stop.root.contains(document.activeElement) ||
      (stop.region === 'conversation' && regionOf(document.activeElement) === 'conversation'),
  );
  const next =
    at < 0 ? (step > 0 ? all[0] : all.at(-1)) : all[(at + step + all.length) % all.length];
  if (!next || next === all[at]) return false;
  land(next.target);
  return true;
}

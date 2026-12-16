const CARD_WIDTH = 256;
const GAP = 12;
const INSET = 12;
const MIN_WIDTH = 744 + 2 * (CARD_WIDTH + GAP + INSET);

export function resolveSessionDetailsCardLayout(width: number, height: number, panelOpen: boolean) {
  return {
    mode: !panelOpen && width >= MIN_WIDTH && height >= 160 ? 'inline' : 'popover',
    density: height >= 480 ? 'full' : height >= 320 ? 'compact' : 'essential',
    width: CARD_WIDTH,
    right: INSET,
  } as const;
}

export const shape = {
  item: 'rounded-lg',
  bg: 'rounded-lg',
  mergedBg: 'rounded-lg',
  button: 'rounded-lg',
  input: 'rounded-lg',
  container: 'rounded-xl',
  chip: 'rounded-sm',
  focusRing: 'rounded-[10px]',
  bgRadius: 8,
  containerRadius: 12,
  mergedRadius: 8,
  chipRadius: 4,
} as const;

export function nestedRadius(outerRadius: number, inset: number, borderWidth = 0) {
  return Math.max(0, outerRadius - inset - borderWidth);
}

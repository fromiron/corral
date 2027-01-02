import type { VisualCapturePair } from '@corral/contracts';

export type Crop = NonNullable<VisualCapturePair['changedRegions']>[number];
type Size = Pick<VisualCapturePair['head'], 'width' | 'height'>;

const NARROW = 600;
const DETAIL = { width: 360, height: 120, x: 120, y: 36 };
const SCENE = { width: 640, height: 360, x: 160, y: 120 };

function around({ x, y, width, height }: Crop, shot: Size, room = DETAIL): Crop {
  const span = (
    start: number,
    length: number,
    least: number,
    padding: number,
    full: number,
    anchor = 0.5,
  ) => {
    const size = Math.min(full, Math.max(least, length + padding * 2));
    const offset = start - Math.round((size - length) * anchor);
    return [Math.max(0, Math.min(full - size, offset)), size] as const;
  };
  const [left, wide] =
    shot.width <= NARROW
      ? ([0, shot.width] as const)
      : span(x, width, room.width, room.x, shot.width);
  const [top, tall] = span(y, height, room.height, room.y, shot.height, 2 / 3);
  return { x: left, y: top, width: wide, height: tall };
}

const touches = (a: Crop, b: Crop) =>
  a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;

function union(a: Crop, b: Crop): Crop {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

const enlarges = ({ width, height }: Crop, shot: Size) =>
  shot.width <= NARROW
    ? height <= shot.height * 0.75
    : width <= shot.width * 0.6 && height <= shot.height * 0.7;

export function cropRegions(regions: readonly Crop[], shot: Size, focus?: Crop): Crop[] {
  const crops: Crop[] = [];
  const add = (next: Crop) => {
    let crop = next;
    for (let i = crops.length - 1; i >= 0; i--) {
      const other = crops[i];
      if (!other || !touches(other, crop)) continue;
      crops.splice(i, 1);
      crop = union(crop, other);
    }
    crops.push(crop);
  };
  for (const region of regions) add(around(region, shot));
  if (!crops.every((crop) => enlarges(crop, shot))) return [];
  if (focus) {
    const near = around(focus, shot);
    const index = crops.findIndex((crop) => touches(crop, near));
    const crop = crops[index];
    const framed = crop && union(crop, near);
    if (framed && enlarges(framed, shot)) {
      crops.splice(index, 1);
      add(framed);
    }
  }
  return crops.every((crop) => enlarges(crop, shot)) ? crops : [];
}

export function cropScene(focus: Crop, shot: Size) {
  const crop = around(focus, shot, SCENE);
  return enlarges(crop, shot) ? crop : undefined;
}

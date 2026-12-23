import { KEY_COLORS, type KeyName } from './motions.ts';

export interface Picture {
  data: Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
}

interface Figure {
  pixels: number[];
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const KEY_REACH = 96;
const SOLID = 16;
const PADDING = 4;
const INNER = 3;
const BLEND_MISS = 40;

const distance = (data: Picture['data'], at: number, key: readonly [number, number, number]) =>
  Math.hypot((data[at] ?? 0) - key[0], (data[at + 1] ?? 0) - key[1], (data[at + 2] ?? 0) - key[2]);

function besides(cells: Uint8Array, at: number, width: number) {
  const x = at % width;
  return [
    ...(x > 0 ? [at - 1] : []),
    ...(x + 1 < width ? [at + 1] : []),
    ...(at >= width ? [at - width] : []),
    ...(at + width < cells.length ? [at + width] : []),
  ];
}

function blendOf(
  data: Picture['data'],
  at: number,
  from: number,
  key: readonly [number, number, number],
) {
  let along = 0;
  let length = 0;
  for (const part of [0, 1, 2] as const) {
    const whole = (data[from + part] ?? 0) - key[part];
    along += ((data[at + part] ?? 0) - key[part]) * whole;
    length += whole * whole;
  }
  const share = Math.min(1, Math.max(0, along / length));
  const parts = ([0, 1, 2] as const).map(
    (part) => (data[at + part] ?? 0) - (key[part] + ((data[from + part] ?? 0) - key[part]) * share),
  );
  return { share, miss: Math.hypot(...parts) };
}

export function clearKey({ data, width, height }: Picture, key: KeyName): Picture {
  const color = KEY_COLORS[key];
  const cleared = data.slice();
  const depth = new Uint8Array(width * height).fill(INNER);
  for (let at = 0; at < depth.length; at += 1)
    if (distance(data, at * 4, color) <= KEY_REACH) {
      depth[at] = 0;
      cleared.fill(0, at * 4, at * 4 + 4);
    }
  const around = (at: number, reach: number) => {
    const found: number[] = [];
    const x = at % width;
    const y = Math.floor(at / width);
    for (let row = Math.max(0, y - reach); row <= Math.min(height - 1, y + reach); row += 1)
      for (
        let column = Math.max(0, x - reach);
        column <= Math.min(width - 1, x + reach);
        column += 1
      )
        found.push(row * width + column);
    return found;
  };
  const edge: number[] = [];
  for (let ring = 1; ring < INNER; ring += 1)
    for (let at = 0; at < depth.length; at += 1)
      if (
        depth[at] === INNER &&
        besides(depth, at, width).some((next) => depth[next] === ring - 1)
      ) {
        depth[at] = ring;
        edge.push(at);
      }
  for (const at of edge) {
    let best = { miss: BLEND_MISS, from: -1, share: 1 };
    for (const from of around(at, INNER)) {
      if ((depth[from] ?? 0) <= (depth[at] ?? 0)) continue;
      const blend = blendOf(data, at * 4, from * 4, color);
      if (blend.miss < best.miss) best = { ...blend, from };
    }
    if (best.from < 0) continue;
    cleared.set(data.subarray(best.from * 4, best.from * 4 + 3), at * 4);
    cleared[at * 4 + 3] = Math.round(best.share * 255);
  }
  return { data: cleared, width, height };
}

export function keyFor({ data }: Picture): KeyName {
  const names = Object.keys(KEY_COLORS) as KeyName[];
  const far = names.map((name) => {
    const distances: number[] = [];
    for (let at = 0; at < data.length; at += 4)
      if ((data[at + 3] ?? 0) > SOLID) distances.push(distance(data, at, KEY_COLORS[name]));
    distances.sort((a, b) => a - b);
    return { name, nearest: distances[Math.floor(distances.length * 0.01)] ?? 0 };
  });
  return far.reduce((best, next) => (next.nearest > best.nearest ? next : best)).name;
}

function figuresIn({ data, width, height }: Picture): Figure[] {
  const seen = new Uint8Array(width * height);
  const solid = (at: number) => !seen[at] && (data[at * 4 + 3] ?? 0) > SOLID;
  const figures: Figure[] = [];
  for (let start = 0; start < seen.length; start += 1) {
    if (!solid(start)) continue;
    const figure: Figure = { pixels: [], left: width, top: height, right: 0, bottom: 0 };
    const open = [start];
    seen[start] = 1;
    const visit = (at: number) => {
      if (!solid(at)) return;
      seen[at] = 1;
      open.push(at);
    };
    for (let at = open.pop(); at !== undefined; at = open.pop()) {
      const x = at % width;
      const y = Math.floor(at / width);
      figure.pixels.push(at);
      figure.left = Math.min(figure.left, x);
      figure.right = Math.max(figure.right, x + 1);
      figure.top = Math.min(figure.top, y);
      figure.bottom = Math.max(figure.bottom, y + 1);
      if (x > 0) visit(at - 1);
      if (x + 1 < width) visit(at + 1);
      if (y > 0) visit(at - width);
      if (y + 1 < height) visit(at + width);
    }
    figures.push(figure);
  }
  return figures;
}

const middle = ({ left, right }: Figure) => (left + right) / 2;

function join(figures: Figure[]): Figure {
  return {
    pixels: figures.flatMap(({ pixels }) => pixels),
    left: Math.min(...figures.map(({ left }) => left)),
    top: Math.min(...figures.map(({ top }) => top)),
    right: Math.max(...figures.map(({ right }) => right)),
    bottom: Math.max(...figures.map(({ bottom }) => bottom)),
  };
}

export function framesIn(strip: Picture, count: number): Picture[] | null {
  const figures = figuresIn(strip).sort((a, b) => b.pixels.length - a.pixels.length);
  const largest = figures[0]?.pixels.length ?? 0;
  const bodies = figures
    .slice(0, count)
    .filter(({ pixels }) => pixels.length >= Math.max(120, largest * 0.2))
    .sort((a, b) => middle(a) - middle(b));
  if (bodies.length < count) return null;
  const parts = bodies.map((body) => [body]);
  for (const loose of figures.slice(count)) {
    if (loose.pixels.length < Math.max(12, largest * 0.002)) continue;
    const gaps = bodies.map((body) => Math.abs(middle(body) - middle(loose)));
    parts[gaps.indexOf(Math.min(...gaps))]?.push(loose);
  }
  const poses = parts.map(join);
  const all = join(poses);
  const width = Math.max(...poses.map(({ left, right }) => right - left)) + PADDING * 2;
  const height = all.bottom - all.top + PADDING * 2;
  return poses.map((pose) => {
    const data = new Uint8ClampedArray(width * height * 4);
    const shift = Math.floor((width - (pose.right - pose.left)) / 2) - pose.left;
    for (const at of pose.pixels) {
      const x = (at % strip.width) + shift;
      const y = Math.floor(at / strip.width) - all.top + PADDING;
      data.set(strip.data.subarray(at * 4, at * 4 + 4), (y * width + x) * 4);
    }
    return { data, width, height };
  });
}

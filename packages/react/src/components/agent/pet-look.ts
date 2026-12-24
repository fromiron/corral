export interface PetLook {
  eye: number;
  width: number;
}

const WIDTH = 192;
const HEIGHT = 208;
const EYE_RING = [
  [-8, 0],
  [8, 0],
  [0, -8],
  [0, 8],
  [-6, -6],
  [6, -6],
  [-6, 6],
  [6, 6],
] as const;
const PLAIN: PetLook = { eye: 90, width: 110 };

export function measureLook(rgba: Uint8ClampedArray): PetLook {
  const light = new Float32Array(WIDTH * HEIGHT);
  const rows = Array.from({ length: HEIGHT }, (_, y) => {
    let left = WIDTH;
    let right = -1;
    let filled = 0;
    for (let x = 0; x < WIDTH; x++) {
      const at = (y * WIDTH + x) * 4;
      if ((rgba[at + 3] ?? 0) < 140) continue;
      left = Math.min(left, x);
      right = x;
      filled++;
      light[at / 4] =
        (rgba[at] ?? 0) * 0.25 + (rgba[at + 1] ?? 0) * 0.65 + (rgba[at + 2] ?? 0) * 0.1;
    }
    return { left, right, filled, width: right - left + 1 };
  });
  const top = rows.findIndex((row) => row.filled >= 5);
  if (top < 0) return PLAIN;
  const height = rows.findLastIndex((row) => row.filled >= 5) - top + 1;
  const width = Math.max(
    ...rows.slice(top, top + Math.ceil(height * 0.52)).map((row) => row.width),
  );
  const crown = rows.findIndex((row, y) => y >= top && row.filled >= width / 2);
  const throat = top + Math.round(height * 0.4);
  const neck = rows.slice(throat, top + Math.round(height * 0.65)).map((row) => row.filled);
  const outline = Math.round(crown * 0.38 + (throat + neck.indexOf(Math.min(...neck))) * 0.62);

  const alpha = (x: number, y: number) => rgba[(y * WIDTH + x) * 4 + 3] ?? 0;
  const shade = (x: number, y: number) => light[y * WIDTH + x] ?? 0;
  const darkDisc = (x: number, y: number) => {
    if (alpha(x, y) < 210) return 0;
    const inside =
      (shade(x, y) + shade(x - 2, y) + shade(x + 2, y) + shade(x, y - 2) + shade(x, y + 2)) / 5;
    if (inside > 98) return 0;
    let contrast = 0;
    let lighter = 0;
    for (const [dx, dy] of EYE_RING) {
      if (alpha(x + dx, y + dy) < 150) return 0;
      const around = shade(x + dx, y + dy);
      contrast += Math.min(88, around - inside);
      if (around > inside + 18) lighter++;
    }
    return lighter < 5 ? 0 : contrast / 8 + (70 - inside) * 0.6;
  };

  let eye = outline;
  let best = 24;
  for (let y = top + Math.round(height * 0.13); y < top + height * 0.49; y++) {
    const row = rows[y];
    if (!row) break;
    const middle = Math.round((row.left + row.right) / 2);
    for (let apart = 10; apart <= Math.min(36, width * 0.32); apart++)
      for (let shift = -4; shift <= 4; shift++) {
        const left = darkDisc(middle + shift - apart, y);
        if (left < 14) continue;
        const right = darkDisc(middle + shift + apart, y);
        if (right <= 14) continue;
        const pair =
          Math.min(left, right) * 0.72 +
          (left + right) * 0.14 -
          Math.abs(y - outline) * 0.32 -
          Math.abs(apart - 19) * 0.25;
        if (pair > best) {
          best = pair;
          eye = y;
        }
      }
  }
  return { eye, width };
}

const looks = new Map<string, PetLook>();

export const knownLook = (src: string) => looks.get(src);

export function readLook(sheet: HTMLImageElement, src: string): PetLook {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d');
  context?.drawImage(sheet, 0, 0);
  const look = context ? measureLook(context.getImageData(0, 0, WIDTH, HEIGHT).data) : PLAIN;
  looks.set(src, look);
  return look;
}

import { describe, expect, it } from 'vitest';
import { measureLook } from '../src/components/agent/pet-look.ts';

const WIDTH = 192;
const HEIGHT = 208;
type Shape = { x: number; y: number; rx: number; ry: number; shade: number };
const draw = (shapes: Shape[]) => {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (const { x, y, rx, ry, shade } of shapes)
    for (let row = 0; row < HEIGHT; row++)
      for (let column = 0; column < WIDTH; column++)
        if (((column - x) / rx) ** 2 + ((row - y) / ry) ** 2 <= 1)
          rgba.set([shade, shade, shade, 255], (row * WIDTH + column) * 4);
  return rgba;
};
const head = { x: 96, y: 80, rx: 45, ry: 38, shade: 220 };
const body = { x: 96, y: 160, rx: 34, ry: 46, shade: 200 };
const eyes = (y: number) => [
  { x: 77, y, rx: 5, ry: 5, shade: 20 },
  { x: 115, y, rx: 5, ry: 5, shade: 20 },
];

describe('where a pet looks from', () => {
  it('finds the eyes, however tall the ears above them are', () => {
    const ears = [
      { x: 74, y: 34, rx: 9, ry: 30, shade: 220 },
      { x: 118, y: 34, rx: 9, ry: 30, shade: 220 },
    ];
    for (const extra of [[], ears]) {
      const look = measureLook(draw([body, head, ...extra, ...eyes(84)]));
      expect(Math.abs(look.eye - 84)).toBeLessThanOrEqual(3);
      expect(look.width).toBeGreaterThanOrEqual(88);
    }
  });

  it('takes a height within the head when it finds no eyes, and a plain one for an empty picture', () => {
    const { eye } = measureLook(draw([body, head]));
    expect(eye).toBeGreaterThan(60);
    expect(eye).toBeLessThan(110);
    expect(measureLook(draw([]))).toEqual({ eye: 90, width: 110 });
  });
});

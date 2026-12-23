import { expect, it } from 'vitest';
import { clearKey, framesIn, keyFor, type Picture } from './frames.ts';

function strip(width: number, height: number, boxes: [number, number, number, number][]): Picture {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let at = 0; at < data.length; at += 4) data.set([250, 6, 250, 255], at);
  for (const [left, top, wide, high] of boxes)
    for (let y = top; y < top + high; y += 1)
      for (let x = left; x < left + wide; x += 1) data.set([90, 60, 30, 255], (y * width + x) * 4);
  return { data, width, height };
}

const topOf = ({ data, width }: Picture) =>
  Math.floor(data.findIndex((value, at) => at % 4 === 3 && value > 0) / 4 / width);

it('cuts a strip into its poses, keeping how high each one jumps', () => {
  const picture = strip(240, 80, [
    [10, 40, 30, 30],
    [90, 10, 30, 30],
    [170, 40, 30, 30],
    [100, 44, 5, 5],
    [60, 2, 1, 1],
  ]);
  const frames = framesIn(clearKey(picture, 'magenta'), 3);
  expect(frames).toHaveLength(3);
  const [first, second, third] = frames as [Picture, Picture, Picture];
  expect([second.width, second.height]).toEqual([first.width, first.height]);
  expect(topOf(first) - topOf(second)).toBe(30);
  expect(topOf(third)).toBe(topOf(first));
  const solid = second.data.filter((value, at) => at % 4 === 3 && value > 0).length;
  expect(solid).toBe(30 * 30 + 5 * 5);
});

it('takes the background color out of a blended edge and leaves a dark outline alone', () => {
  const picture = strip(60, 40, [
    [10, 10, 20, 20],
    [40, 10, 12, 20],
  ]);
  const at = (x: number, y: number) => (y * 60 + x) * 4;
  for (let y = 10; y < 30; y += 1) {
    picture.data.set([170, 33, 140, 255], at(9, y));
    picture.data.set([10, 10, 10, 255], at(40, y));
  }
  const { data } = clearKey(picture, 'magenta');
  const [red, green, blue, alpha] = data.subarray(at(9, 20), at(9, 20) + 4);
  expect([red, green, blue]).toEqual([90, 60, 30]);
  expect(alpha).toBeGreaterThan(90);
  expect(alpha).toBeLessThan(165);
  expect([...data.subarray(at(40, 20), at(40, 20) + 4)]).toEqual([10, 10, 10, 255]);
});

it('refuses a strip whose poses run into each other', () => {
  const picture = strip(240, 80, [
    [10, 20, 120, 40],
    [170, 20, 40, 40],
  ]);
  expect(framesIn(clearKey(picture, 'magenta'), 3)).toBeNull();
});

it('picks a background that the pet itself does not use', () => {
  const pink = strip(20, 20, []);
  expect(keyFor(pink)).not.toBe('magenta');
});

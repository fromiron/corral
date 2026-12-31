type Image = { width: number; height: number; data: Buffer };

const TILE = 8;
const GAP = 3;

export function comparePixels(base: Image, head: Image) {
  const { width, height } = base;
  if (width !== head.width || height !== head.height) return;
  const columns = Math.ceil(width / TILE);
  const rows = Math.ceil(height / TILE);
  const tiles = new Uint8Array(columns * rows);
  let changed = 0;
  for (let i = 0; i < base.data.length; i += 4) {
    if (base.data.readUInt32LE(i) === head.data.readUInt32LE(i)) continue;
    changed++;
    const pixel = i / 4;
    const row = Math.floor(Math.floor(pixel / width) / TILE);
    tiles[row * columns + Math.floor((pixel % width) / TILE)] = 1;
  }
  const regions = clusters(tiles, columns, rows)?.map(({ left, top, right, bottom }) => {
    const x = left * TILE;
    const y = top * TILE;
    return {
      x,
      y,
      width: Math.min(width, (right + 1) * TILE) - x,
      height: Math.min(height, (bottom + 1) * TILE) - y,
    };
  });
  return { changed, ratio: changed / (width * height), ...(regions?.length ? { regions } : {}) };
}

function clusters(tiles: Uint8Array, columns: number, rows: number) {
  const total = tiles.reduce((sum, tile) => sum + tile, 0);
  if (!total || total > tiles.length / 2) return;
  const found: { left: number; top: number; right: number; bottom: number }[] = [];
  for (let start = tiles.indexOf(1); start !== -1; start = tiles.indexOf(1, start)) {
    if (found.length === 3) return;
    const box = { left: columns, top: rows, right: 0, bottom: 0 };
    const pending = [start];
    tiles[start] = 0;
    for (let tile = pending.pop(); tile !== undefined; tile = pending.pop()) {
      const column = tile % columns;
      const row = Math.floor(tile / columns);
      box.left = Math.min(box.left, column);
      box.right = Math.max(box.right, column);
      box.top = Math.min(box.top, row);
      box.bottom = Math.max(box.bottom, row);
      for (let y = Math.max(0, row - GAP); y <= Math.min(rows - 1, row + GAP); y++)
        for (let x = Math.max(0, column - GAP); x <= Math.min(columns - 1, column + GAP); x++) {
          const near = y * columns + x;
          if (!tiles[near]) continue;
          tiles[near] = 0;
          pending.push(near);
        }
    }
    found.push(box);
  }
  return found;
}

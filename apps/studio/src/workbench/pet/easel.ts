import { PET_CELL, PET_COLUMNS, PET_SHEET_ROWS } from '@corral/contracts';
import { clearKey, framesIn, keyFor, type Picture } from './frames.ts';
import { type KeyName, MIRRORED_ROW, PET_MOTIONS, type PetMotion } from './motions.ts';

const PORTRAIT_SIDE = 768;
const MARGIN = 5;
const GUIDE = { x: 18, y: 16 };

function board(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const brush = canvas.getContext('2d', { willReadFrequently: true });
  if (!brush) throw new Error('This browser cannot draw.');
  brush.imageSmoothingQuality = 'high';
  return { canvas, brush };
}

const base64Of = (canvas: HTMLCanvasElement) => canvas.toDataURL('image/png').split(',')[1] ?? '';

async function open(image: Blob, longest = Number.POSITIVE_INFINITY) {
  const bitmap = await createImageBitmap(image);
  const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
  const drawn = board(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  drawn.brush.drawImage(bitmap, 0, 0, drawn.canvas.width, drawn.canvas.height);
  bitmap.close();
  return drawn;
}

const readBoard = ({ canvas, brush }: ReturnType<typeof board>): Picture =>
  brush.getImageData(0, 0, canvas.width, canvas.height);

function boardOf({ data, width, height }: Picture) {
  const drawn = board(width, height);
  drawn.brush.putImageData(new ImageData(data, width, height), 0, 0);
  return drawn;
}

export interface Portrait {
  shown: string;
  reference: string;
}

export interface PetSheetBoard {
  place(motion: PetMotion, strip: Blob, key: KeyName): Promise<boolean>;
  shown(): string;
  blob(): Promise<Blob>;
}

export interface Easel {
  reference(image: Blob): Promise<{ picture: string; key: KeyName }>;
  portrait(image: Blob, key: KeyName): Promise<Portrait>;
  guide(motion: PetMotion): string;
  sheet(): PetSheetBoard;
}

export const canvasEasel: Easel = {
  async reference(image) {
    const drawn = await open(image, PORTRAIT_SIDE);
    const small = await open(image, 128);
    return { picture: base64Of(drawn.canvas), key: keyFor(readBoard(small)) };
  },
  async portrait(image, key) {
    const drawn = await open(image, PORTRAIT_SIDE);
    const cleared = framesIn(clearKey(readBoard(drawn), key), 1)?.[0];
    if (!cleared) throw new Error('No pet was drawn.');
    return {
      reference: base64Of(drawn.canvas),
      shown: boardOf(cleared).canvas.toDataURL('image/webp'),
    };
  },
  guide(motion) {
    const { frames } = PET_MOTIONS[motion];
    const { canvas, brush } = board(frames * PET_CELL.width, PET_CELL.height);
    brush.fillStyle = '#f7f7f7';
    brush.fillRect(0, 0, canvas.width, canvas.height);
    brush.lineWidth = 2;
    for (let slot = 0; slot < frames; slot += 1) {
      const left = slot * PET_CELL.width;
      brush.strokeStyle = '#111111';
      brush.strokeRect(left + 1, 1, PET_CELL.width - 2, PET_CELL.height - 2);
      brush.strokeStyle = '#2f80ed';
      brush.strokeRect(
        left + GUIDE.x,
        GUIDE.y,
        PET_CELL.width - GUIDE.x * 2,
        PET_CELL.height - GUIDE.y * 2,
      );
    }
    return base64Of(canvas);
  },
  sheet() {
    const { canvas, brush } = board(
      PET_CELL.width * PET_COLUMNS,
      PET_CELL.height * PET_SHEET_ROWS[0],
    );
    return {
      async place(motion, strip, key) {
        const { row, frames: count } = PET_MOTIONS[motion];
        const frames = framesIn(clearKey(readBoard(await open(strip)), key), count);
        if (!frames) return false;
        const mirrored = motion === 'running-right' ? MIRRORED_ROW : null;
        for (const at of mirrored === null ? [row] : [row, mirrored])
          brush.clearRect(0, at * PET_CELL.height, canvas.width, PET_CELL.height);
        frames.forEach((frame, column) => {
          const scale = Math.min(
            1,
            (PET_CELL.width - MARGIN * 2) / frame.width,
            (PET_CELL.height - MARGIN * 2) / frame.height,
          );
          const width = frame.width * scale;
          const height = frame.height * scale;
          const x = column * PET_CELL.width + (PET_CELL.width - width) / 2;
          const y = (PET_CELL.height - height) / 2;
          const pose = boardOf(frame).canvas;
          brush.drawImage(pose, x, row * PET_CELL.height + y, width, height);
          if (mirrored === null) return;
          brush.save();
          brush.translate(x + width, mirrored * PET_CELL.height + y);
          brush.scale(-1, 1);
          brush.drawImage(pose, 0, 0, width, height);
          brush.restore();
        });
        return true;
      },
      shown: () => canvas.toDataURL('image/webp'),
      blob: () =>
        new Promise((resolve, reject) =>
          canvas.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error('The pet could not be packed.'))),
            'image/webp',
            1,
          ),
        ),
    };
  },
};

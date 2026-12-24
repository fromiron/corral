import { type DrawnFace, type MeetingBotFace, type PetFace, petSheetPath } from '@corral/contracts';
import type { PetLook } from './pet-look.ts';
import { type PetPose, PetSprite } from './pet-sprite.tsx';

interface Motion {
  sheet: string;
  look: PetLook;
  head: { left: number; top: number; side: number };
}

const FACES: Record<DrawnFace, { background: string; head: string; motion: Motion }> = {
  horse: {
    background: '#cfe0f7',
    head: new URL('./faces/horse.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/horse.webp', import.meta.url).href,
      head: { left: 25.5, top: 19, side: 143 },
      look: { eye: 93, width: 108 },
    },
  },
  rabbit: {
    background: '#f6cfa3',
    head: new URL('./faces/rabbit.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/rabbit.webp', import.meta.url).href,
      head: { left: 24, top: 18, side: 144 },
      look: { eye: 104, width: 85 },
    },
  },
  cat: {
    background: '#bfe1d6',
    head: new URL('./faces/cat.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/cat.webp', import.meta.url).href,
      head: { left: 24, top: 15, side: 143 },
      look: { eye: 87, width: 104 },
    },
  },
  bear: {
    background: '#cbd7f8',
    head: new URL('./faces/bear.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/bear.webp', import.meta.url).href,
      head: { left: 26.5, top: 22, side: 139 },
      look: { eye: 93, width: 103 },
    },
  },
  owl: {
    background: '#eed2e9',
    head: new URL('./faces/owl.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/owl.webp', import.meta.url).href,
      head: { left: 24.5, top: 23, side: 143 },
      look: { eye: 98, width: 108 },
    },
  },
  penguin: {
    background: '#c9e4f3',
    head: new URL('./faces/penguin.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/penguin.webp', import.meta.url).href,
      head: { left: 27, top: 20, side: 139 },
      look: { eye: 92, width: 101 },
    },
  },
  fox: {
    background: '#fbdcc4',
    head: new URL('./faces/fox.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/fox.webp', import.meta.url).href,
      head: { left: 28, top: 19, side: 138 },
      look: { eye: 87, width: 103 },
    },
  },
  turtle: {
    background: '#e1ecbf',
    head: new URL('./faces/turtle.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/turtle.webp', import.meta.url).href,
      head: { left: 27.5, top: 23, side: 138 },
      look: { eye: 99, width: 91 },
    },
  },
  dog: {
    background: '#f3e2c4',
    head: new URL('./faces/dog.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/dog.webp', import.meta.url).href,
      head: { left: 22, top: 17, side: 148 },
      look: { eye: 90, width: 118 },
    },
  },
  frog: {
    background: '#d2efc9',
    head: new URL('./faces/frog.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/frog.webp', import.meta.url).href,
      head: { left: 19.5, top: 9, side: 153 },
      look: { eye: 57, width: 119 },
    },
  },
  koala: {
    background: '#dedbf2',
    head: new URL('./faces/koala.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/koala.webp', import.meta.url).href,
      head: { left: 18.5, top: 10, side: 153 },
      look: { eye: 85, width: 146 },
    },
  },
};

const PET_FILL = 0.9;
const HEAD_FILL = 0.88;
const CELL_WIDTH = 192;
const TINTS = Object.values(FACES).map(({ background }) => background);
const tintOf = (face: PetFace) => TINTS[Number.parseInt(face.slice(4, 6), 16) % TINTS.length];

export const isPetFace = (face: MeetingBotFace): face is PetFace => face.startsWith('pet:');

interface BotFaceProps {
  face: MeetingBotFace;
  size: number;
  pose?: PetPose | undefined;
}

export function BotFace({ face, size, pose }: BotFaceProps) {
  const pet = isPetFace(face);
  const motion = !pet && pose ? FACES[face].motion : undefined;
  return (
    <span
      aria-hidden
      data-bot-face={pet ? 'pet' : face}
      className={`relative grid shrink-0 justify-items-center overflow-hidden rounded-full ${pet ? 'items-center' : 'items-end'}`}
      style={{
        width: size,
        height: size,
        backgroundColor: pet ? tintOf(face) : FACES[face].background,
      }}
    >
      {pet ? (
        <PetSprite src={petSheetPath(face)} size={size * PET_FILL} pose={pose} />
      ) : motion ? (
        <MovingHead motion={motion} size={size} pose={pose} />
      ) : (
        <img
          src={FACES[face].head}
          alt=""
          width={size * HEAD_FILL}
          height={size * HEAD_FILL}
          draggable={false}
          className="block max-w-none"
        />
      )}
    </span>
  );
}

function MovingHead({
  motion: { sheet, head },
  size,
  pose,
}: {
  motion: Motion;
  size: number;
  pose: PetPose | undefined;
}) {
  const scale = (size * HEAD_FILL) / head.side;
  return (
    <span
      className="absolute"
      style={{
        left: (size * (1 - HEAD_FILL)) / 2 - head.left * scale,
        top: size * (1 - HEAD_FILL) - head.top * scale,
      }}
    >
      <PetSprite src={sheet} size={CELL_WIDTH * scale} pose={pose} />
    </span>
  );
}

export const sheetOf = (face: MeetingBotFace): { src: string; look: PetLook | null } =>
  isPetFace(face)
    ? { src: petSheetPath(face), look: null }
    : { src: FACES[face].motion.sheet, look: FACES[face].motion.look };

export function BotFigure({ face, size, pose = 'idle' }: BotFaceProps) {
  return (
    <span
      aria-hidden
      className="pet-greets grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      <PetSprite src={sheetOf(face).src} size={size} pose={pose} />
    </span>
  );
}

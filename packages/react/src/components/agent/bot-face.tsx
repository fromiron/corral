import { type DrawnFace, type MeetingBotFace, type PetFace, petSheetPath } from '@corral/contracts';
import { type PetPose, PetSprite } from './pet-sprite.tsx';

interface Motion {
  sheet: string;
  head: { left: number; top: number; side: number };
}

const FACES: Record<
  DrawnFace,
  { background: string; head: string; figure: string; motion?: Motion }
> = {
  horse: {
    background: '#cfe0f7',
    head: new URL('./faces/horse.webp', import.meta.url).href,
    figure: new URL('./figures/horse.webp', import.meta.url).href,
    motion: {
      sheet: new URL('./sheets/horse.webp', import.meta.url).href,
      head: { left: 40.9, top: 22.7, side: 110.2 },
    },
  },
  rabbit: {
    background: '#f6cfa3',
    head: new URL('./faces/rabbit.webp', import.meta.url).href,
    figure: new URL('./figures/rabbit.webp', import.meta.url).href,
  },
  cat: {
    background: '#bfe1d6',
    head: new URL('./faces/cat.webp', import.meta.url).href,
    figure: new URL('./figures/cat.webp', import.meta.url).href,
  },
  bear: {
    background: '#cbd7f8',
    head: new URL('./faces/bear.webp', import.meta.url).href,
    figure: new URL('./figures/bear.webp', import.meta.url).href,
  },
  owl: {
    background: '#eed2e9',
    head: new URL('./faces/owl.webp', import.meta.url).href,
    figure: new URL('./figures/owl.webp', import.meta.url).href,
  },
  penguin: {
    background: '#c9e4f3',
    head: new URL('./faces/penguin.webp', import.meta.url).href,
    figure: new URL('./figures/penguin.webp', import.meta.url).href,
  },
  fox: {
    background: '#fbdcc4',
    head: new URL('./faces/fox.webp', import.meta.url).href,
    figure: new URL('./figures/fox.webp', import.meta.url).href,
  },
  turtle: {
    background: '#e1ecbf',
    head: new URL('./faces/turtle.webp', import.meta.url).href,
    figure: new URL('./figures/turtle.webp', import.meta.url).href,
  },
  dog: {
    background: '#f3e2c4',
    head: new URL('./faces/dog.webp', import.meta.url).href,
    figure: new URL('./figures/dog.webp', import.meta.url).href,
  },
  frog: {
    background: '#d2efc9',
    head: new URL('./faces/frog.webp', import.meta.url).href,
    figure: new URL('./figures/frog.webp', import.meta.url).href,
  },
  koala: {
    background: '#dedbf2',
    head: new URL('./faces/koala.webp', import.meta.url).href,
    figure: new URL('./figures/koala.webp', import.meta.url).href,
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

export function BotFigure({ face, size, pose = 'idle' }: BotFaceProps) {
  const sheet = isPetFace(face) ? petSheetPath(face) : FACES[face].motion?.sheet;
  return (
    <span
      aria-hidden
      className="pet-greets grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      {sheet ? (
        <PetSprite src={sheet} size={size} pose={pose} />
      ) : isPetFace(face) ? null : (
        <img
          src={FACES[face].figure}
          alt=""
          width={size}
          height={size}
          draggable={false}
          className="block max-w-none"
        />
      )}
    </span>
  );
}

import { type DrawnFace, type MeetingBotFace, type PetFace, petSheetPath } from '@corral/contracts';
import type { CSSProperties, ReactNode } from 'react';
import { type PetPose, PetSprite } from './pet-sprite.tsx';

const INK = '#2b2430';
const CREAM = '#fff6ea';

const eyes = (left: number, right: number, y: number, r = 1.7) => (
  <g fill={INK}>
    <ellipse cx={left} cy={y} rx={r * 0.86} ry={r} />
    <ellipse cx={right} cy={y} rx={r * 0.86} ry={r} />
  </g>
);

const smile = (y: number, color = INK) => (
  <path
    d={`M21.4 ${y}q1.3 1.5 2.6 0q1.3 1.5 2.6 0`}
    fill="none"
    stroke={color}
    strokeWidth="1.1"
    strokeLinecap="round"
    strokeLinejoin="round"
  />
);

const FACES: Record<DrawnFace, { background: string; drawing: ReactNode }> = {
  horse: {
    background: '#cfe0f7',
    drawing: (
      <>
        <g fill="#8b5b3e">
          <path d="M14.6 17.4 13.6 7.6c4 .5 6.6 2.6 7.6 6z" />
          <path d="M33.4 17.4 34.4 7.6c-4 .5-6.6 2.6-7.6 6z" />
          <path d="M24 11.4c7.2 0 11.6 4.6 11.4 11-.2 5-1.8 8.2-2.7 12-.9 4.2-4.1 7.2-8.7 7.2s-7.8-3-8.7-7.2c-.9-3.8-2.5-7-2.7-12-.2-6.4 4.2-11 11.4-11z" />
        </g>
        <g fill="#c48d6c">
          <path d="m15.7 14.6-.5-4.6c1.9.5 3.2 1.5 3.9 3z" />
          <path d="m32.3 14.6.5-4.6c-1.9.5-3.2 1.5-3.9 3z" />
        </g>
        <path
          d="M24.2 7.4c3.9 1.4 5.6 5.4 4 11.4-1.7-1-3.2-2.2-4.2-4.2-.9 2.2-2.2 3.5-4.2 4.4-1.3-5.9.5-10.1 4.4-11.6z"
          fill="#33251f"
        />
        <ellipse cx="24" cy="34.2" rx="8" ry="6.6" fill={CREAM} />
        {eyes(17.8, 30.2, 24.6)}
        <g fill="#d9a58e">
          <ellipse cx="21" cy="32.2" rx="1.1" ry="1.4" />
          <ellipse cx="27" cy="32.2" rx="1.1" ry="1.4" />
        </g>
        {smile(36)}
      </>
    ),
  },
  rabbit: {
    background: '#f6cfa3',
    drawing: (
      <>
        <g fill={CREAM}>
          <ellipse cx="17.6" cy="14" rx="4.4" ry="10.5" transform="rotate(-9 17.6 14)" />
          <ellipse cx="30.4" cy="14" rx="4.4" ry="10.5" transform="rotate(9 30.4 14)" />
          <ellipse cx="24" cy="31" rx="13" ry="11.8" />
        </g>
        <g fill="#f4b9a4">
          <ellipse cx="17.8" cy="14.6" rx="1.9" ry="6.8" transform="rotate(-9 17.8 14.6)" />
          <ellipse cx="30.2" cy="14.6" rx="1.9" ry="6.8" transform="rotate(9 30.2 14.6)" />
          <circle cx="15.8" cy="33.8" r="2.1" />
          <circle cx="32.2" cy="33.8" r="2.1" />
        </g>
        {eyes(18.6, 29.4, 30)}
        <path d="M22.8 32.6h2.4L24 34z" fill="#d9786a" />
        {smile(34.6)}
      </>
    ),
  },
  cat: {
    background: '#bfe1d6',
    drawing: (
      <>
        <path
          d="M11.6 10.4c.2-1.4 1.7-1.9 2.8-1l6 5.1a18 18 0 0 1 7.2 0l6-5.1c1.1-.9 2.6-.4 2.8 1l1.3 15.8C37.7 34 32 40.5 24 40.5S10.3 34 10.3 26.2z"
          fill="#2f5f55"
        />
        <path d="m14 13.6 4 3.3-3.6 2.9zM34 13.6l-4 3.3 3.6 2.9z" fill="#88b8a9" />
        <g fill="#f5f3d7">
          <ellipse cx="18" cy="26" rx="3.2" ry="3.5" />
          <ellipse cx="30" cy="26" rx="3.2" ry="3.5" />
        </g>
        {eyes(18.6, 29.4, 26.2, 1.9)}
        <ellipse cx="24" cy="33.2" rx="5.2" ry="4" fill={CREAM} />
        <path d="M22.5 31h3L24 32.7z" fill="#d9786a" />
        {smile(33.6)}
      </>
    ),
  },
  bear: {
    background: '#cbd7f8',
    drawing: (
      <>
        <g fill="#50679f">
          <circle cx="13.6" cy="15.6" r="5.6" />
          <circle cx="34.4" cy="15.6" r="5.6" />
          <ellipse cx="24" cy="27" rx="14.6" ry="13.4" />
        </g>
        <g fill="#8ea2d3">
          <circle cx="13.6" cy="15.6" r="2.6" />
          <circle cx="34.4" cy="15.6" r="2.6" />
        </g>
        <ellipse cx="24" cy="32" rx="6.8" ry="5.2" fill={CREAM} />
        <g fill={CREAM}>
          <circle cx="17.6" cy="25" r="2.3" />
          <circle cx="30.4" cy="25" r="2.3" />
        </g>
        {eyes(17.9, 30.1, 25.2, 1.5)}
        <ellipse cx="24" cy="30" rx="2.3" ry="1.6" fill={INK} />
        {smile(33)}
      </>
    ),
  },
  owl: {
    background: '#eed2e9',
    drawing: (
      <>
        <path
          d="M9.6 9.6c4 .3 7.3 1.7 9.6 3.7a20 20 0 0 1 9.6 0c2.3-2 5.6-3.4 9.6-3.7-.5 3.6-1.3 6.2-2 8.2 1.2 2.4 1.8 5 1.8 7.8 0 8.6-6.2 15-14.2 15s-14.2-6.4-14.2-15c0-2.8.6-5.4 1.8-7.8-.7-2-1.5-4.6-2-8.2z"
          fill="#7b4a75"
        />
        <path
          d="M24 40.6c-4.6 0-7.6-2.7-9-6.2 2.6-2 5.6-3 9-3s6.4 1 9 3c-1.4 3.5-4.4 6.2-9 6.2z"
          fill="#a878a1"
        />
        <g fill={CREAM}>
          <circle cx="17.8" cy="24" r="6" />
          <circle cx="30.2" cy="24" r="6" />
        </g>
        {eyes(18.8, 29.2, 24.2, 2.6)}
        <g fill={CREAM}>
          <circle cx="19.4" cy="23" r=".8" />
          <circle cx="29.8" cy="23" r=".8" />
        </g>
        <path d="M21.8 28h4.4L24 32z" fill="#f2b04c" />
      </>
    ),
  },
  penguin: {
    background: '#c9e4f3',
    drawing: (
      <>
        <path
          d="M24 8.8c9 0 14.8 6.6 14.8 15.6S33 41 24 41 9.2 33.4 9.2 24.4 15 8.8 24 8.8z"
          fill="#2c3c52"
        />
        <path
          d="M24 20c1.7-3 4.3-4.4 7-4.1 3.3.4 5.2 3.3 5 7.3-.4 9-5.2 15.2-12 15.2S12.4 32.2 12 23.2c-.2-4 1.7-6.9 5-7.3 2.7-.3 5.3 1.1 7 4.1z"
          fill={CREAM}
        />
        {eyes(18.2, 29.8, 24)}
        <path
          d="M20.4 27.4c2.2-1.5 5-1.5 7.2 0-.8 2.3-2 3.5-3.6 3.5s-2.8-1.2-3.6-3.5z"
          fill="#f2a03c"
        />
        <g fill="#f7c3ae">
          <circle cx="15.8" cy="28.6" r="1.9" />
          <circle cx="32.2" cy="28.6" r="1.9" />
        </g>
      </>
    ),
  },
  fox: {
    background: '#fbdcc4',
    drawing: (
      <>
        <path
          d="M10 9.2c.1-1.2 1.5-1.7 2.4-.9l7 6.3a19 19 0 0 1 9.2 0l7-6.3c.9-.8 2.3-.3 2.4.9l.6 14.6c0 5.6-7.4 16.4-14.6 16.4S9.4 29.4 9.4 23.8z"
          fill="#d96b32"
        />
        <path d="m12.8 12.6 4.3 4-4 3.6zM35.2 12.6l-4.3 4 4 3.6z" fill="#7a3417" />
        <path
          d="M9.6 25.4c4.6-.6 9 1.2 11.6 5.2L24 33l2.8-2.4c2.6-4 7-5.8 11.6-5.2-1.2 5.9-7.9 14.8-14.4 14.8S10.8 31.3 9.6 25.4z"
          fill={CREAM}
        />
        {eyes(17.8, 30.2, 24.6)}
        <ellipse cx="24" cy="33.2" rx="2.4" ry="1.8" fill={INK} />
      </>
    ),
  },
  turtle: {
    background: '#e1ecbf',
    drawing: (
      <>
        <ellipse cx="24" cy="35" rx="20" ry="23" fill="#6b8a3c" />
        <path
          d="m24 14.6 5.4 4.2-2 6.2h-6.8l-2-6.2zM12.4 21.4l4.2-.4 2 6.2-4 4.4H8.2zM35.6 21.4l-4.2-.4-2 6.2 4 4.4h6.4z"
          fill="#8fae56"
        />
        <ellipse cx="24" cy="32" rx="10.8" ry="9.6" fill="#b5cf78" />
        {eyes(19.4, 28.6, 31)}
        <path
          d="M16.8 28.2q2.4-1.5 4.6-.2M31.2 28.2q-2.4-1.5-4.6-.2"
          fill="none"
          stroke="#6b8a3c"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
        <path
          d="M20.6 35.6q3.4 2.5 6.8 0"
          fill="none"
          stroke={INK}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </>
    ),
  },
  dog: {
    background: '#f3e2c4',
    drawing: (
      <>
        <ellipse cx="24" cy="26.4" rx="12.8" ry="13.6" fill="#c98f56" />
        <path
          d="M20 13.4c1.2 5 .8 9.6-1.6 13.8-2.2 3.9-1.2 9 5.6 9s7.8-5.1 5.6-9C27.2 23 26.8 18.4 28 13.4a13 13 0 0 0-8 0z"
          fill={CREAM}
        />
        <path
          d="M14.8 12.6c-5.6.6-8.2 6-7.6 13.2.4 4.6 2.6 7.2 4.8 6.4 3-1.1 2.6-6 3.4-10.6.5-3 1.9-5.4 3.6-7.6-1.2-1-2.6-1.6-4.2-1.4zM33.2 12.6c5.6.6 8.2 6 7.6 13.2-.4 4.6-2.6 7.2-4.8 6.4-3-1.1-2.6-6-3.4-10.6-.5-3-1.9-5.4-3.6-7.6 1.2-1 2.6-1.6 4.2-1.4z"
          fill="#7c5130"
        />
        {eyes(19, 29, 25.4)}
        <ellipse cx="24" cy="30" rx="2.7" ry="2" fill={INK} />
        {smile(33.4)}
      </>
    ),
  },
  frog: {
    background: '#d2efc9',
    drawing: (
      <>
        <g fill="#55a15b">
          <circle cx="15.4" cy="17.4" r="6.4" />
          <circle cx="32.6" cy="17.4" r="6.4" />
          <ellipse cx="24" cy="28.4" rx="16" ry="11.8" />
        </g>
        <g fill={CREAM}>
          <circle cx="15.4" cy="17" r="4.2" />
          <circle cx="32.6" cy="17" r="4.2" />
        </g>
        {eyes(16.2, 31.8, 17.4, 2.2)}
        <path
          d="M14.8 29q9.2 7.6 18.4 0"
          fill="none"
          stroke="#24522c"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <g fill="#86c480">
          <circle cx="12.8" cy="28.6" r="2" />
          <circle cx="35.2" cy="28.6" r="2" />
        </g>
      </>
    ),
  },
  koala: {
    background: '#dedbf2',
    drawing: (
      <>
        <g fill="#8d8fa8">
          <circle cx="11.8" cy="19" r="7.6" />
          <circle cx="36.2" cy="19" r="7.6" />
          <ellipse cx="24" cy="27" rx="13.2" ry="13" />
        </g>
        <g fill="#f3d3d8">
          <circle cx="11.8" cy="19.4" r="4" />
          <circle cx="36.2" cy="19.4" r="4" />
        </g>
        {eyes(17.6, 30.4, 25)}
        <ellipse cx="24" cy="28.8" rx="3.2" ry="4.6" fill="#3c3a4c" />
        <path
          d="M21 35.8q3 2 6 0"
          fill="none"
          stroke={INK}
          strokeWidth="1.2"
          strokeLinecap="round"
        />
      </>
    ),
  },
};

const PET_FILL = 0.9;
const TINTS = Object.values(FACES).map(({ background }) => background);
const tintOf = (face: PetFace) => TINTS[Number.parseInt(face.slice(4, 6), 16) % TINTS.length];

export const isPetFace = (face: MeetingBotFace): face is PetFace => face.startsWith('pet:');

export function BotFace({
  face,
  size,
  pose,
}: {
  face: MeetingBotFace;
  size: number;
  pose?: PetPose | undefined;
}) {
  if (isPetFace(face))
    return (
      <span
        aria-hidden
        data-bot-face="pet"
        className="grid shrink-0 place-items-center overflow-hidden rounded-full"
        style={{ width: size, height: size, backgroundColor: tintOf(face) }}
      >
        <PetSprite src={petSheetPath(face)} size={size * PET_FILL} pose={pose} />
      </span>
    );
  const { background, drawing } = FACES[face];
  return (
    <svg
      viewBox="0 0 48 48"
      width={size}
      height={size}
      aria-hidden="true"
      data-bot-face={face}
      className="block size-(--bot-face) shrink-0 overflow-hidden rounded-full"
      style={{ '--bot-face': `${size}px` } as CSSProperties}
    >
      <circle cx="24" cy="24" r="24" fill={background} />
      {drawing}
    </svg>
  );
}

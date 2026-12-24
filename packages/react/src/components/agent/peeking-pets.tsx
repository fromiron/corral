import type { MeetingBotFace } from '@corral/contracts';
import { motion, useReducedMotion } from 'motion/react';
import { type CSSProperties, type KeyboardEvent, useRef, useState } from 'react';
import { spring } from '../../lib/springs.ts';
import { cn } from '../../lib/utils.ts';
import { Tooltip } from '../ui/tooltip.tsx';
import { sheetOf } from './bot-face.tsx';
import { knownLook, type PetLook, readLook } from './pet-look.ts';
import { type PetPose, PetSprite } from './pet-sprite.tsx';

export type PetActivity = 'rest' | 'working' | 'drafting' | 'sealed' | 'failed';

export interface PeekingPet {
  id: string;
  name: string;
  detail?: string | undefined;
  face: MeetingBotFace;
  activity: PetActivity;
  status?: string | undefined;
  finished?: string | undefined;
  chosen: boolean;
  apart?: boolean;
}

const HANDS = 157;
const EYE_GAP = 0.144;
const LEAST_REACH = 0.255;
const LAGS = [0, 310, 640, 170, 490, 790, 370];
const HOVER_INTENT = 120;
const CROWD = 6;
const FOCUS_ARCH =
  'outline-none after:pointer-events-none after:absolute after:inset-x-0 after:top-0 after:-bottom-3 after:rounded-lg focus-visible:after:border-2 focus-visible:after:border-focus-ring';

const ACTING: Record<Exclude<PetActivity, 'rest'>, { pose: PetPose; rise: number }> = {
  working: { pose: 'running', rise: 0.97 },
  drafting: { pose: 'review', rise: 0.88 },
  sealed: { pose: 'waiting', rise: 0.61 },
  failed: { pose: 'failed', rise: 0.41 },
};
const GESTURES = {
  wave: { pose: 'waving', rise: 0.88 },
  jump: { pose: 'jumping', rise: 0.73 },
} as const;
const CHOSEN = 0.56;

export function PeekingPets({
  label,
  pets,
  greet = false,
  disabled = false,
  onPress,
  className,
}: {
  label: string;
  pets: readonly PeekingPet[];
  greet?: boolean;
  disabled?: boolean;
  onPress(id: string): void;
  className?: string;
}) {
  const [stop, setStop] = useState<string | null>(null);
  const tabStop = pets.some((pet) => pet.id === stop) ? stop : pets[0]?.id;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = pets.findIndex((pet) => pet.id === tabStop);
    const to = {
      ArrowLeft: (at + pets.length - 1) % pets.length,
      ArrowRight: (at + 1) % pets.length,
      Home: 0,
      End: pets.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    event.currentTarget.querySelectorAll('button')[to]?.focus({ preventScroll: true });
  };
  return (
    <div
      role="toolbar"
      aria-label={label}
      data-crowded={pets.length > CROWD || undefined}
      className={cn('peeking-pets flex min-w-0 items-end justify-end', className)}
      onKeyDown={onKeyDown}
    >
      {pets.map((pet, index) => (
        <Peeking
          key={pet.id}
          pet={pet}
          index={index}
          greet={greet}
          disabled={disabled}
          tabStop={pet.id === tabStop}
          onFocus={() => setStop(pet.id)}
          onPress={() => onPress(pet.id)}
        />
      ))}
    </div>
  );
}

function Peeking({
  pet: { name, detail, face, activity, status, finished, chosen, apart },
  index,
  greet,
  disabled,
  tabStop,
  onFocus,
  onPress,
}: {
  pet: PeekingPet;
  index: number;
  greet: boolean;
  disabled: boolean;
  tabStop: boolean;
  onFocus(): void;
  onPress(): void;
}) {
  const reduce = useReducedMotion() ?? false;
  const sheet = sheetOf(face);
  const [, setMeasured] = useState<PetLook | null>(null);
  const look = sheet.look ?? knownLook(sheet.src);
  const [near, setNear] = useState(false);
  const [gesture, setGesture] = useState<keyof typeof GESTURES | null>(greet ? 'wave' : null);
  const [before, setBefore] = useState({ finished, chosen });
  if (before.finished !== finished || before.chosen !== chosen) {
    setBefore({ finished, chosen });
    if (finished && before.finished !== finished) setGesture('jump');
    else if (chosen && !before.chosen && !near) setGesture('wave');
  }
  if (gesture && (activity !== 'rest' || reduce)) setGesture(null);
  const intent = useRef(0);
  const approach = () => {
    setNear(true);
    setGesture((now) => now ?? 'wave');
  };
  const leave = () => {
    window.clearTimeout(intent.current);
    setNear(false);
  };
  const acting = activity === 'rest' ? (gesture ? GESTURES[gesture] : null) : ACTING[activity];
  const rise = Math.max(acting?.rise ?? 0, near ? 1 : 0, chosen ? CHOSEN : 0);
  return (
    <Tooltip
      content={
        <>
          {name}
          {detail ? <span className="ms-1.5 opacity-75">{detail}</span> : null}
        </>
      }
      className="max-w-72"
      sideOffset={6}
      delayDuration={HOVER_INTENT}
    >
      <button
        type="button"
        data-peeking={activity}
        aria-label={[name, detail, status].filter(Boolean).join(', ')}
        aria-pressed={chosen}
        aria-disabled={disabled || undefined}
        tabIndex={tabStop ? 0 : -1}
        className={cn(
          'peeking-pet relative cursor-pointer rounded-lg [-webkit-tap-highlight-color:transparent]',
          rise ? 'z-10 h-16' : 'h-12',
          apart && 'ms-2 @md/composer-surface:ms-3.5',
          FOCUS_ARCH,
        )}
        style={
          {
            '--pet-width': look?.width ?? 110,
            '--pet-lag': `-${LAGS[index % LAGS.length]}ms`,
          } as CSSProperties
        }
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch')
            intent.current = window.setTimeout(approach, HOVER_INTENT);
        }}
        onPointerLeave={leave}
        onFocus={(event) => {
          onFocus();
          if (event.currentTarget.matches(':focus-visible')) approach();
        }}
        onBlur={leave}
        onClick={disabled ? undefined : onPress}
      >
        {look ? (
          <motion.span
            aria-hidden
            className="peeking-pet-figure pointer-events-none"
            style={
              {
                '--pet-eye': look.eye,
                '--pet-reach': Math.max(LEAST_REACH, (HANDS - look.eye) / 192 - EYE_GAP),
              } as CSSProperties
            }
            initial={{ '--pet-rise': greet ? -1 : 0 } as never}
            animate={{ '--pet-rise': rise } as never}
            transition={reduce ? { duration: 0 } : spring.slow}
          >
            <PetSprite
              src={sheet.src}
              size="var(--pet-figure)"
              pose={acting?.pose}
              onAnimationEnd={() => setGesture(null)}
            />
          </motion.span>
        ) : (
          <img
            hidden
            alt=""
            src={sheet.src}
            onLoad={(event) => setMeasured(readLook(event.currentTarget, sheet.src))}
          />
        )}
      </button>
    </Tooltip>
  );
}

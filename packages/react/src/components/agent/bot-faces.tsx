import type { MeetingBotFace } from '@corral/contracts';
import { cn } from '../../lib/utils.ts';
import { AgentAvatar } from './agent-primitives.tsx';

export interface BotFacesProps {
  people: readonly { id: string; name: string; face?: MeetingBotFace | undefined }[];
  size?: number;
  className?: string;
}

const STEP = 0.76;
const GAP = 2;

export function BotFaces({ people, size = 28, className }: BotFacesProps) {
  const cut = size / 2 + GAP;
  const underNext = `radial-gradient(circle at ${size * (STEP + 0.5)}px 50%, transparent ${cut}px, #000 ${cut + 0.5}px)`;
  return (
    <span aria-hidden className={cn('flex shrink-0 items-center', className)}>
      {people.map((person, index) => (
        <span
          key={person.id}
          className="flex"
          style={{
            marginLeft: index ? size * (STEP - 1) : 0,
            maskImage: index < people.length - 1 ? underNext : undefined,
          }}
        >
          <AgentAvatar name={person.name} face={person.face} size={size} round />
        </span>
      ))}
    </span>
  );
}

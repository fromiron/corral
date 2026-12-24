import type { MeetingBotFace } from '@corral/contracts';
import { AgentAvatar, cn } from '@corral/react/components';

export interface Person {
  id: string;
  name: string;
  face?: MeetingBotFace | undefined;
}

export function FaceStack({
  people,
  size,
  label,
  className,
}: {
  people: readonly Person[];
  size: number;
  label?: string | undefined;
  className?: string | undefined;
}) {
  if (!people.length) return null;
  return (
    <span
      {...(label
        ? {
            role: 'img',
            'aria-label': label,
            title: people.map((person) => person.name).join(', '),
          }
        : { 'aria-hidden': true })}
      data-face-stack
      className={cn('inline-flex shrink-0', className)}
    >
      {people.map((person, index) => (
        <AgentAvatar
          key={person.id}
          name={person.name}
          face={person.face}
          size={size}
          round
          className={cn('rounded-full', index > 0 && '-ml-1.5 ring-2 ring-card')}
        />
      ))}
    </span>
  );
}

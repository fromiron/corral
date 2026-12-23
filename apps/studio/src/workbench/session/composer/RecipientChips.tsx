import type { MeetingBotFace } from '@corral/contracts';
import { AgentAvatar, Button, cn } from '@corral/react/components';
import type { MouseEvent } from 'react';
import { useTranslations } from 'use-intl';

export type Recipients = 'auto' | readonly string[];

const pressedByPointer = (event: MouseEvent) => event.detail > 0;

function Chip({
  recipient,
  name,
  detail,
  face,
  avatar = false,
  pressed,
  disabled,
  onPress,
}: {
  recipient: string;
  name: string;
  detail?: string | undefined;
  face?: MeetingBotFace | undefined;
  avatar?: boolean;
  pressed: boolean;
  disabled: boolean;
  onPress: (event: MouseEvent) => void;
}) {
  const tail = / \S{1,8}$/.exec(name)?.[0] ?? '';
  return (
    <Button
      size="compact"
      variant="ghost"
      active={pressed}
      aria-pressed={pressed}
      data-recipient={recipient}
      title={detail ? `${name} · ${detail}` : name}
      disabled={disabled}
      onClick={onPress}
      className={cn('max-w-44 min-w-0 aria-pressed:text-foreground', avatar && 'pl-1.5')}
    >
      {avatar ? <AgentAvatar name={name} face={face} size={18} /> : null}
      <span data-slot="recipient-name" className="flex min-w-0 whitespace-pre">
        <span className="min-w-0 truncate">{name.slice(0, name.length - tail.length)}</span>
        {tail}
      </span>
    </Button>
  );
}

export function RecipientChips({
  id,
  value,
  people,
  alone,
  disabled,
  onChange,
  onPointerPress,
  auto = true,
  reason,
}: {
  id?: string;
  value: Recipients;
  people: readonly {
    id: string;
    name: string;
    detail?: string | undefined;
    face?: MeetingBotFace | undefined;
  }[];
  alone?: string;
  disabled: boolean;
  auto?: boolean;
  reason?: string;
  onChange: (next: Recipients) => void;
  onPointerPress?: () => void;
}) {
  const t = useTranslations('Meetings');
  const chosen = value === 'auto' ? [] : value;
  const said =
    value === 'auto'
      ? t('recipients.auto')
      : people
          .filter((person) => chosen.includes(person.id))
          .map((person) => person.name)
          .join(', ');
  const toggled = (person: string): Recipients => {
    const next = chosen.includes(person)
      ? chosen.filter((item) => item !== person)
      : person === alone
        ? [person]
        : [...chosen.filter((item) => item !== alone), person];
    return next.length || !auto ? next : 'auto';
  };
  const press = (next: Recipients) => (event: MouseEvent) => {
    onChange(next);
    if (pressedByPointer(event)) onPointerPress?.();
  };
  return (
    <fieldset
      id={id}
      aria-label={[t('recipients.label', { name: said }), reason].filter(Boolean).join('. ')}
      data-slot="recipient-chips"
      className="flex min-w-0 flex-wrap items-center gap-1"
    >
      {auto ? (
        <Chip
          recipient="auto"
          name={t('recipients.auto')}
          pressed={value === 'auto'}
          disabled={disabled}
          onPress={press('auto')}
        />
      ) : null}
      {people.map((person) => (
        <Chip
          key={person.id}
          recipient={person.id}
          name={person.name}
          detail={person.detail}
          face={person.face}
          avatar
          pressed={chosen.includes(person.id)}
          disabled={disabled}
          onPress={press(toggled(person.id))}
        />
      ))}
    </fieldset>
  );
}

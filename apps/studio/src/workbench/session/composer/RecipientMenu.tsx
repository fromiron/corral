import {
  AgentAvatar,
  Button,
  Menu,
  MenuCheckboxItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from '@corral/react/components';
import { ChevronDown } from '@corral/react/icons';
import { useTranslations } from 'use-intl';
import { FaceStack, type Person } from '../../FaceStack.tsx';
import { menuOpenChange } from './focus.ts';

export type Recipients = 'auto' | readonly string[];
export type AnswerMethod = 'chat' | 'together' | 'apart';

export function RecipientMenu({
  value,
  people,
  alone,
  disabled,
  auto = true,
  method = 'chat',
  onMethod,
  onChange,
  toInput,
}: {
  value: Recipients;
  people: readonly (Person & { detail?: string | undefined })[];
  alone: string;
  disabled: boolean;
  auto?: boolean;
  method?: AnswerMethod;
  onMethod?: ((method: AnswerMethod) => void) | undefined;
  onChange(next: Recipients): void;
  toInput?: (() => void) | undefined;
}) {
  const t = useTranslations('Meetings.recipients');
  const ids = value === 'auto' ? [] : value;
  const chosen = method === 'chat' ? people.filter((person) => ids.includes(person.id)) : [];
  const said =
    method === 'chat'
      ? chosen.map((person) => person.name).join(', ') || t('auto')
      : t(method === 'together' ? 'together' : 'apart');
  const toggled = (id: string): Recipients => {
    const next = ids.includes(id)
      ? ids.filter((item) => item !== id)
      : id === alone
        ? [id]
        : [...ids.filter((item) => item !== alone), id];
    return next.length ? next : 'auto';
  };
  const pick = (next: Recipients) => {
    onMethod?.('chat');
    onChange(next);
  };
  return (
    <Menu onOpenChange={toInput ? menuOpenChange(toInput) : undefined}>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="compact"
            data-recipients={method === 'chat' ? ids.join(' ') || 'auto' : method}
            aria-label={t('label', { name: said })}
            disabled={disabled}
            className="max-w-56 min-w-0 gap-1.5 text-muted-foreground"
          />
        }
      >
        <FaceStack people={chosen} size={18} />
        <span className="truncate">{said}</span>
        <ChevronDown aria-hidden="true" />
      </MenuTrigger>
      <MenuPopup align="start" className="min-w-64">
        {auto ? (
          <MenuCheckboxItem
            className="h-auto py-1.5"
            closeOnClick
            data-recipient="auto"
            label={t('auto')}
            checked={method === 'chat' && value === 'auto'}
            onCheckedChange={() => pick('auto')}
          >
            {choice(t('auto'), t('autoHint'))}
          </MenuCheckboxItem>
        ) : null}
        {people.map((person) => (
          <MenuCheckboxItem
            className="h-auto py-1.5"
            key={person.id}
            data-recipient={person.id}
            label={person.name}
            checked={method === 'chat' && ids.includes(person.id)}
            onCheckedChange={() => pick(toggled(person.id))}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <AgentAvatar name={person.name} face={person.face} size={22} round />
              {choice(person.name, person.detail)}
            </span>
          </MenuCheckboxItem>
        ))}
        {onMethod ? (
          <>
            <MenuSeparator />
            {(['together', 'apart'] as const).map((item) => (
              <MenuCheckboxItem
                className="h-auto py-1.5"
                key={item}
                closeOnClick
                data-answer-method={item}
                label={t(item)}
                checked={method === item}
                onCheckedChange={() => onMethod(method === item ? 'chat' : item)}
              >
                {choice(t(item), t(`${item}Hint`))}
              </MenuCheckboxItem>
            ))}
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

const choice = (name: string, detail: string | undefined) => (
  <span className="grid min-w-0">
    <span className="truncate text-foreground">{name}</span>
    {detail ? <span className="truncate text-caption text-muted-foreground">{detail}</span> : null}
  </span>
);

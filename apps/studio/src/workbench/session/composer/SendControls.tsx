import {
  Button,
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuShortcut,
  MenuTrigger,
} from '@corral/react/components';
import { ChevronDown } from '@corral/react/icons';
import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { sendKeyLabels } from '../../../shortcuts.ts';
import {
  menuSends,
  type SendChoice,
  type SendKeyRole,
  type SendKind,
  type Situation,
  type SteerTarget,
} from '../../composerIntent.ts';
import type { Preferences } from '../../preferences.ts';
import { menuOpenChange } from './focus.ts';

export { menuSends };

const choices: readonly SendChoice[] = ['join', 'queue', 'interrupt'];
type Keys = Record<SendKeyRole, SendKind>;

export function KeyHint({
  id,
  keys,
  situation,
  loading = false,
  sendKey,
}: {
  id?: string;
  keys: Keys;
  situation: Situation;
  loading?: boolean;
  sendKey: Preferences['sendKey'];
}) {
  const tc = useTranslations('Composer');
  const labels = sendKeyLabels(sendKey);
  const offered = menuSends(situation);
  if (situation === 'idle') return null;
  return (
    <span id={id} data-slot="composer-keys" className="sr-only">
      {!loading &&
        choices
          .filter((role) => offered[role])
          .map((role) => (
            <span key={role} data-slot="composer-key">
              {labels[role]} {tc(`keyHint.${keys[role]}`)}.{' '}
            </span>
          ))}
    </span>
  );
}

export function SendMenu({
  situation,
  keys,
  loading,
  sendKey,
  disabled,
  onChoose,
  onClose,
}: {
  situation: Situation;
  keys: Keys;
  loading: boolean;
  sendKey: Preferences['sendKey'];
  disabled: boolean;
  onChoose: (choice: SendChoice) => void;
  onClose?: () => void;
}) {
  const tc = useTranslations('Composer');
  const shortcuts = useId();
  const labels = sendKeyLabels(sendKey);
  const offered = menuSends(situation);
  if (situation === 'idle') return null;
  return (
    <>
      <KeyHint
        id={shortcuts}
        keys={keys}
        situation={situation}
        sendKey={sendKey}
        loading={loading}
      />
      <Menu onOpenChange={menuOpenChange(onClose)}>
        <MenuTrigger
          disabled={disabled}
          render={
            <Button
              variant="ghost"
              size="compact"
              aria-label={tc('changeSendLabel')}
              aria-describedby={shortcuts}
              data-slot="composer-send-menu"
            />
          }
        >
          {tc('changeSend')}
        </MenuTrigger>
        <MenuPopup align="end" side="top">
          <MenuGroup>
            <MenuGroupLabel>{tc('thisMessage')}</MenuGroupLabel>
            <MenuRadioGroup
              value={loading ? null : keys.send}
              onValueChange={(value) => onChoose(value as SendChoice)}
            >
              {choices.map((choice) => (
                <MenuRadioItem
                  key={choice}
                  value={choice}
                  label={tc(`sendAs.${choice}`)}
                  disabled={disabled || !offered[choice]}
                  closeOnClick
                >
                  <span className="flex w-full items-center gap-6">
                    {tc(`sendAs.${choice}`)}
                    <MenuShortcut>{labels[choice]}</MenuShortcut>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
        </MenuPopup>
      </Menu>
    </>
  );
}

export function TargetChip({
  situation,
  kind,
  target,
  targets,
  name,
  loading = false,
  disabled,
  onChoose,
  onClose,
}: {
  situation: Situation;
  kind: SendKind;
  target: string | null;
  targets: readonly SteerTarget[];
  name: string;
  loading?: boolean;
  disabled: boolean;
  onChoose: (id: string) => void;
  onClose?: () => void;
}) {
  const tc = useTranslations('Composer');
  if (situation === 'idle') return null;
  if (loading) return <span aria-hidden="true" data-slot="composer-target-pending" />;
  if (kind === 'queue' || kind === 'new')
    return (
      <span
        data-slot="composer-route"
        className="text-muted-foreground text-body whitespace-nowrap"
      >
        <span className="@max-[420px]/composer:hidden">{tc('queueDestination')}</span>
        <span className="hidden @max-[420px]/composer:inline">{tc('sendAs.queue')}</span>
      </span>
    );
  if (!target) return null;
  const shown = situation === 'awaiting' ? tc('targetAwaiting', { name }) : name;
  const label = `${tc(`sendAs.${kind}`)} · ${shown}`;
  const choosable = targets.some((item) => item.id !== target);
  const text = (
    <span
      data-slot="composer-route"
      title={label}
      className={`flex min-w-0 max-w-64 items-center gap-1 text-body @max-[520px]/composer:max-w-40 @max-[400px]/composer:max-w-32 @max-[340px]/composer:max-w-24 ${situation === 'blocked' ? 'text-warning' : 'text-muted-foreground'}`}
    >
      {situation === 'awaiting' && kind === 'join' ? (
        <>
          <span className="truncate @max-[520px]/composer:hidden">{label}</span>
          <span className="hidden min-w-0 text-start @max-[520px]/composer:grid">
            <span className="truncate leading-3.5">
              {tc('sendAs.join')} · {name}
            </span>
            <span className="truncate text-caption leading-3.5">{tc('readAfterDecision')}</span>
          </span>
        </>
      ) : (
        <span className="truncate">{label}</span>
      )}
      {choosable ? <ChevronDown aria-hidden="true" className="size-3 shrink-0" /> : null}
    </span>
  );
  if (!choosable)
    return (
      <span data-slot="composer-target" className="flex min-w-0">
        {text}
      </span>
    );
  return (
    <Menu onOpenChange={menuOpenChange(onClose)}>
      <MenuTrigger
        data-slot="composer-target"
        disabled={disabled}
        aria-label={tc('targetLabel', { name })}
        className="flex min-w-0 items-center rounded-lg px-1 h-7 hover:bg-hover"
      >
        {text}
      </MenuTrigger>
      <MenuPopup align="start" side="top">
        <MenuRadioGroup value={target} onValueChange={(value) => onChoose(String(value))}>
          {targets.map((item) => (
            <MenuRadioItem key={item.id} value={item.id} closeOnClick>
              {item.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

export function noTargetReason(input: {
  situation: Situation;
  target: string | null;
  loading?: boolean;
}): boolean {
  if (input.situation === 'idle' || input.loading) return false;
  return input.situation === 'noTarget' || !input.target;
}

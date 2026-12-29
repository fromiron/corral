import { Button, Input, InputField, InputGroup } from '@corral/react/components';
import { Eye, EyeOff } from '@corral/react/icons';
import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'use-intl';

export function DecisionAccountInput({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
}) {
  const t = useTranslations('Meetings.judge');
  return (
    <div className="grid gap-1">
      <InputGroup className="w-full">
        <InputField
          index={0}
          label={t('accountId')}
          pattern="[a-fA-F0-9]{32}"
          title={t('accountHint')}
          value={value}
          onChange={(value) => onChange(value.trim())}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
        />
      </InputGroup>
      <p className="m-0 pl-2.5 text-caption text-muted-foreground">{t('accountHint')}</p>
    </div>
  );
}

/** Only reveals the value being entered; stored credentials are never loaded into this field. */
export function ApiKeyInput({
  value,
  onChange,
  disabled = false,
  describedBy,
  placeholder,
  kitLabel = false,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  /** The id of a line that says more about the key, read as the field's description. */
  describedBy?: string;
  /** Shown while the field is empty, such as that a saved key stays when it is left blank. */
  placeholder?: string;
  /** Sets the label like the kit's InputField labels beside it (body size, inset). */
  kitLabel?: boolean;
  error?: string;
}) {
  const t = useTranslations('Models');
  const id = useId();
  const [visible, setVisible] = useState(false);
  const empty = value.length === 0;
  // Shown only while it is typed: emptied, or sent (the field is disabled while it is), it is
  // hidden again.
  useEffect(() => {
    if (empty || disabled) setVisible(false);
  }, [empty, disabled]);
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <label
        htmlFor={id}
        className={
          kitLabel ? 'pl-2.5 text-body text-muted-foreground' : 'text-caption text-muted-foreground'
        }
      >
        {t('apiKeyLabel')}
      </label>
      <div className="flex items-stretch gap-2">
        <Input
          nativeInput
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-describedby={error ? `${id}-error` : describedBy}
          aria-invalid={error ? true : undefined}
          placeholder={placeholder}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={1000}
          font="mono"
          className="min-w-0 flex-1"
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          aria-label={t(visible ? 'hideKey' : 'showKey')}
          title={t(visible ? 'hideKey' : 'showKey')}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
        </Button>
      </div>
      {error ? (
        <p id={`${id}-error`} className="m-0 pl-2.5 text-caption text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

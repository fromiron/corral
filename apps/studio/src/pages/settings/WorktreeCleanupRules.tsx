import { ApiError, WorktreeCleanupApi } from '@corral/client';
import type { WorktreeCleanupRules as Rules } from '@corral/contracts';
import {
  Button,
  Input,
  PreviewCardButton,
  PreviewCardGrid,
  Select,
} from '@corral/react/components';
import {
  Archive,
  Check,
  Clock3,
  Folder,
  GitBranch,
  GitMerge,
  MessagesSquare,
} from '@corral/react/icons';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useWorktreeCleanupSettings } from '../../workbench/cleanupData.ts';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { useServerApi } from '../../workbench/useServerApi.ts';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';

const rules = [
  ['worktreeOnDelete', MessagesSquare],
  ['worktreeOnMerge', GitMerge],
  ['worktreeAfterDays', Clock3],
  ['worktreeSettledAfterDays', Archive],
  ['worktreeUnchanged', GitBranch],
] as const;
const firstPeriod = 7;
const presets = [firstPeriod, 30, 90];
type Age = 'worktreeAfterDays' | 'worktreeSettledAfterDays';

function Duration({
  rule,
  value,
  disabled,
  save,
}: {
  rule: Age;
  value: number;
  disabled: boolean;
  save(days: number): void;
}) {
  const t = useTranslations('WorktreeCleanup');
  const [editing, setEditing] = useState(false);
  const [days, setDays] = useState(String(value));
  const min = rule === 'worktreeAfterDays' ? 1 : 0;
  const next = Number(days);
  const valid = days.trim() !== '' && Number.isInteger(next) && next >= min && next <= 3650;
  const choices = presets.includes(value) ? presets : [...presets, value];
  return (
    <div className="flex flex-col gap-1 px-1">
      <Select
        label={t('duration', { rule: t(`card.${rule}`) })}
        value={editing ? 'custom' : String(value)}
        disabled={disabled}
        options={[
          ...choices.map((n) => ({ value: String(n), label: t('days', { count: n }) })),
          { value: 'custom', label: t('custom') },
        ]}
        onValueChange={(choice) => {
          if (choice === 'custom') {
            setDays(String(value));
            setEditing(true);
          } else {
            setEditing(false);
            if (Number(choice) !== value) save(Number(choice));
          }
        }}
      />
      {editing ? (
        <form
          className="flex flex-wrap items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && !disabled) {
              setEditing(false);
              if (next !== value) save(next);
            }
          }}
        >
          <Input
            type="number"
            min={min}
            max={3650}
            step={1}
            value={days}
            disabled={disabled}
            aria-label={t('customDays', { rule: t(`card.${rule}`) })}
            aria-invalid={!valid || undefined}
            onChange={(event) => setDays(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                setEditing(false);
              }
            }}
          />
          <Button type="submit" variant="secondary" disabled={disabled || !valid}>
            {t('apply')}
          </Button>
          {!valid ? (
            <span role="status" className="text-caption text-danger">
              {t('range', { min, max: 3650 })}
            </span>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}

export function WorktreeCleanupRules() {
  const t = useTranslations('WorktreeCleanup');
  const target = useSettingsRowTarget();
  const api = useServerApi(WorktreeCleanupApi);
  const [version, setVersion] = useState(0);
  const reading = useWorktreeCleanupSettings(version);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<'settingsConflict' | 'saveFailed' | null>(null);
  const ready = reading.state === 'ready' && !saving;
  const change = async (patch: Partial<Rules>) => {
    if (!api || pending.current || reading.state !== 'ready') return;
    pending.current = true;
    setSaving(true);
    setError(null);
    try {
      await api.save({
        revision: reading.value.revision,
        rules: { ...reading.value.rules, ...patch },
      });
      readWorkspaceAgain();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'REVISION_CONFLICT') {
        setError('settingsConflict');
        setVersion((v) => v + 1);
      } else setError('saveFailed');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const current = reading.value;
  return (
    <section
      {...target('worktree-cleanup')}
      aria-label={t('automatic')}
      className="flex min-w-0 flex-col gap-2 py-3"
    >
      <h3 className="text-subtitle">{t('automatic')}</h3>
      {current ? (
        <PreviewCardGrid className="grid-cols-2 sm:grid-cols-3 xl:grid-cols-5">
          {rules.map(([name, Icon], index) => {
            const value = current.rules[name];
            const age = name === 'worktreeAfterDays' || name === 'worktreeSettledAfterDays';
            const on = age ? value !== null : value === true;
            return (
              <div
                key={name}
                {...target(`cleanup:${name}`)}
                className="flex min-w-0 flex-col gap-1"
              >
                <PreviewCardButton
                  index={index}
                  label={t(`card.${name}`)}
                  disabled={!ready}
                  aria-pressed={on}
                  className="w-full aria-pressed:[&>span:first-child]:border-solid aria-pressed:[&>span:first-child]:border-primary aria-pressed:[&>span:first-child]:bg-primary/5"
                  icon={
                    <span aria-hidden="true" className="flex items-center gap-2">
                      <Icon />
                      <span className="w-3 border-t border-current" />
                      <Folder />
                      {on ? <Check className="size-4 text-primary" /> : null}
                    </span>
                  }
                  onClick={() => void change({ [name]: age ? (on ? null : firstPeriod) : !on })}
                />
                {age && typeof value === 'number' ? (
                  <Duration
                    key={value}
                    rule={name}
                    value={value}
                    disabled={!ready}
                    save={(days) => void change({ [name]: days })}
                  />
                ) : null}
              </div>
            );
          })}
        </PreviewCardGrid>
      ) : null}
      {!reading.value && reading.state === 'loading' ? <p role="status">{t('loading')}</p> : null}
      {reading.state === 'failed' ? (
        <div role="alert" className="flex items-center gap-2">
          <span>{t('readSettingsFailed')}</span>
          <Button variant="secondary" onClick={() => setVersion((v) => v + 1)}>
            {t('retry')}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-body text-danger">
          {t(error)}
        </p>
      ) : null}
    </section>
  );
}

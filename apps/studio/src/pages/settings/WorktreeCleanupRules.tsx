import { ApiError, WorktreeCleanupApi } from '@corral/client';
import type { WorktreeCleanupRules as Rules } from '@corral/contracts';
import {
  Button,
  Input,
  PreviewCard,
  PreviewCardGrid,
  PreviewCardGroup,
  Select,
} from '@corral/react/components';
import {
  CircleCheck,
  Clock3,
  Folder,
  GitBranch,
  GitMerge,
  MessagesSquare,
} from '@corral/react/icons';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useWorktreeCleanupSettings } from '../../workbench/cleanupData.ts';
import { SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsRowTarget } from '../../workbench/settingsRowTarget.ts';
import { useServerApi } from '../../workbench/useServerApi.ts';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';

const rules = [
  ['worktreeOnDelete', MessagesSquare],
  ['worktreeOnMerge', GitMerge],
  ['worktreeAfterDays', Clock3],
  ['worktreeSettledAfterDays', CircleCheck],
  ['worktreeUnchanged', GitBranch],
] as const;
const presets = [7, 30, 90];
const isAge = (name: string): name is Age =>
  name === 'worktreeAfterDays' || name === 'worktreeSettledAfterDays';
type Age = 'worktreeAfterDays' | 'worktreeSettledAfterDays';

function Duration({
  rule,
  value,
  disabled,
  save,
}: {
  rule: Age;
  value: number | null;
  disabled: boolean;
  save(days: number): void;
}) {
  const t = useTranslations('WorktreeCleanup');
  const [editing, setEditing] = useState(false);
  const [days, setDays] = useState(String(value ?? ''));
  const min = rule === 'worktreeAfterDays' ? 1 : 0;
  const next = Number(days);
  const valid = days.trim() !== '' && Number.isInteger(next) && next >= min && next <= 3650;
  const choices = value === null || presets.includes(value) ? presets : [...presets, value];
  return (
    <>
      <span className="text-body">{t(`card.${rule}`)}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Select
          label={t('duration', { rule: t(`card.${rule}`) })}
          value={editing ? 'custom' : value === null ? '' : String(value)}
          placeholder={t('choosePeriod')}
          disabled={disabled}
          options={[
            ...choices.map((n) => ({ value: String(n), label: t('days', { count: n }) })),
            { value: 'custom', label: t('custom') },
          ]}
          onValueChange={(choice) => {
            if (choice === 'custom') {
              setDays(String(value ?? ''));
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
    </>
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
  const isOn = (name: (typeof rules)[number][0]) => {
    const value = current?.rules[name];
    return isAge(name)
      ? value !== null && value !== undefined
      : value === true;
  };
  const [choosing, setChoosing] = useState<readonly Age[]>([]);
  const periods = (['worktreeAfterDays', 'worktreeSettledAfterDays'] as const).filter(
    (name) => isOn(name) || choosing.includes(name),
  );
  return (
    <SettingsGroup {...target('worktree-cleanup')} title={t('automatic')} bare>
      {current ? (
        <>
          <PreviewCardGroup
            multiple
            aria-label={t('automatic')}
            value={rules.map(([name]) => name).filter(isOn)}
            disabled={!ready}
            onValueChange={(next) => {
              const patch: Partial<Rules> = {};
              for (const [name] of rules) {
                const want = next.includes(name);
                if (want === isOn(name)) continue;
                if (!isAge(name)) patch[name] = want;
                else if (want)
                  setChoosing((open) =>
                    open.includes(name) ? open.filter((item) => item !== name) : [...open, name],
                  );
                else patch[name] = null;
              }
              if (Object.keys(patch).length) void change(patch);
            }}
            className="-mx-1"
          >
            <PreviewCardGrid className="grid-cols-2 sm:grid-cols-3 xl:grid-cols-5">
              {rules.map(([name, Icon], index) => (
                <div key={name} {...target(`cleanup:${name}`)} className="min-w-0">
                  <PreviewCard
                    index={index}
                    value={name}
                    label={t(`card.${name}`)}
                    preview={
                      <span
                        aria-hidden="true"
                        className="flex size-full items-center justify-center gap-2 text-muted-foreground"
                      >
                        <Icon />
                        <span className="w-3 border-t border-current" />
                        <Folder />
                      </span>
                    }
                  />
                </div>
              ))}
            </PreviewCardGrid>
          </PreviewCardGroup>
          {periods.length ? (
            <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
              {periods.map((name) => {
                const value = current.rules[name];
                return (
                  <Duration
                    key={`${name}:${value}`}
                    rule={name}
                    value={value}
                    disabled={!ready}
                    save={(days) => {
                      setChoosing((open) => open.filter((item) => item !== name));
                      void change({ [name]: days });
                    }}
                  />
                );
              })}
            </div>
          ) : null}
        </>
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
    </SettingsGroup>
  );
}

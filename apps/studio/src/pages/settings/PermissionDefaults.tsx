import type { PermissionMode } from '@corral/contracts';
import {
  Button,
  cn,
  PreviewCard,
  PreviewCardGrid,
  PreviewCardGroup,
} from '@corral/react/components';
import { Check, CircleHelp, ListChecks, Pencil, Shield, Terminal } from '@corral/react/icons';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { hasTrustedCheck } from '../../workbench/PermissionModePicker.tsx';
import { useReading } from '../../workbench/reading.ts';
import { usePermissionSetting } from '../../workbench/usePermissionSetting.ts';

const MODES = ['legacy', 'ask', 'accept_edits', 'accept_checks', 'auto'] as const;
const UNSET = 'unset';
const VALUES = [UNSET, ...MODES] as const;

type Lane = 'goes' | 'asks' | 'rules';
const LANES: Record<PermissionMode, readonly [Lane, Lane, Lane]> = {
  legacy: ['rules', 'rules', 'rules'],
  ask: ['asks', 'asks', 'asks'],
  accept_edits: ['goes', 'asks', 'asks'],
  accept_checks: ['goes', 'goes', 'asks'],
  auto: ['goes', 'goes', 'goes'],
};
const ACTIONS = [
  { kind: 'edits', Icon: Pencil },
  { kind: 'checks', Icon: ListChecks },
  { kind: 'commands', Icon: Terminal },
] as const;

const UNCHECKED: readonly [Lane, Lane, Lane] = ['goes', 'asks', 'asks'];

function ModePicture({ mode, unchecked }: { mode: PermissionMode | null; unchecked: boolean }) {
  const lanes = mode ? (mode === 'accept_checks' && unchecked ? UNCHECKED : LANES[mode]) : null;
  return (
    <div
      aria-hidden="true"
      data-mode-picture={mode ?? UNSET}
      className="flex size-full flex-col justify-center gap-[10%] bg-card px-[11%]"
    >
      {ACTIONS.map(({ kind, Icon }, index) => {
        const lane = lanes?.[index] ?? null;
        return (
          <div key={kind} data-lane={lane ?? 'unknown'} className="flex items-center gap-[7%]">
            <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
            <span className="flex h-3.5 min-w-0 flex-1 items-center">
              <span
                className={cn(
                  lane ? 'h-0.5 rounded-full' : 'h-0',
                  lane === 'goes'
                    ? 'w-full bg-success'
                    : lane === 'asks'
                      ? 'w-2/5 bg-warning'
                      : lane === 'rules'
                        ? 'w-full bg-muted-foreground/60'
                        : 'w-full border-t border-dashed border-border',
                )}
              />
              {lane === 'asks' ? (
                <CircleHelp className="ml-[6%] size-3.5 shrink-0 text-warning" strokeWidth={1.5} />
              ) : null}
            </span>
            {lane === 'rules' ? (
              <Shield
                data-rules-mark=""
                className="size-3.5 shrink-0 text-muted-foreground"
                strokeWidth={1.5}
              />
            ) : (
              <Check
                className={cn(
                  'size-3.5 shrink-0 text-success',
                  lane === 'goes' ? null : 'invisible',
                )}
                strokeWidth={2}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function Defaults({ projectId }: { projectId?: string }) {
  const t = useTranslations('PermissionDefaults');
  const modes = useTranslations('Composer.permissionMode');
  const setting = usePermissionSetting(
    projectId ? { kind: 'project', projectId } : { kind: 'personal' },
  );
  const { harnesses } = useServices();
  const checks = useReading(`trusted-checks:${projectId ?? ''}`, '', async () =>
    projectId && harnesses ? hasTrustedCheck(harnesses, projectId) : true,
  );
  const unchecked = checks.state === 'ready' && !checks.value;
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const headingId = useId();
  const { value } = setting;
  const inherited = value && 'inherited' in value ? value.inherited : null;
  const chosen = pending ?? (value ? (value.permissionMode ?? UNSET) : '');
  const applied =
    chosen === UNSET ? (inherited?.mode ?? null) : chosen ? (chosen as PermissionMode) : null;
  const choose = async (next: string) => {
    if (pending || !value || next === chosen) return;
    setPending(next);
    setFailed(false);
    try {
      await setting.save(next === UNSET ? null : (next as PermissionMode));
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  };
  return (
    <section
      data-permission-defaults={projectId ? 'project' : 'personal'}
      aria-labelledby={headingId}
      aria-busy={!value && !setting.error}
      className="flex flex-col gap-4 border-b border-border py-6"
    >
      <h3 id={headingId} className="m-0 text-body text-foreground">
        {t(projectId ? 'projectTitle' : 'personalTitle')}
      </h3>
      {!value && setting.error ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="m-0 text-body text-muted-foreground">
            {t('unread')}
          </p>
          <Button variant="secondary" size="compact" onClick={() => void setting.reload()}>
            {t('reload')}
          </Button>
        </div>
      ) : (
        <>
          <PreviewCardGroup
            value={chosen}
            values={VALUES}
            onValueChange={(next) => void choose(next)}
            aria-labelledby={headingId}
            className="-mx-1"
          >
            <PreviewCardGrid className="grid-cols-2 sm:grid-cols-3 xl:grid-cols-6">
              <PreviewCard
                index={0}
                value={UNSET}
                label={
                  inherited
                    ? `${modes(inherited.mode)} · ${modes(`source.${inherited.source}`)}`
                    : t('corral')
                }
                preview={<ModePicture mode={inherited?.mode ?? null} unchecked={unchecked} />}
              />
              {MODES.map((mode, index) => (
                <PreviewCard
                  key={mode}
                  index={index + 1}
                  value={mode}
                  label={modes(mode)}
                  preview={<ModePicture mode={mode} unchecked={unchecked} />}
                />
              ))}
            </PreviewCardGrid>
          </PreviewCardGroup>
          {applied ? (
            <p data-mode-says="" className="m-0 text-body text-muted-foreground">
              {modes(applied === 'accept_checks' && unchecked ? 'emptyHint' : `${applied}Hint`)}
            </p>
          ) : null}
        </>
      )}
      {failed ? (
        <p role="alert" className="m-0 text-body text-danger">
          {t('saveFailed')}
        </p>
      ) : null}
    </section>
  );
}

export function PermissionDefaults({ projectId }: { projectId?: string }) {
  return useServices().mode === 'server' ? (
    <Defaults {...(projectId ? { projectId } : {})} />
  ) : null;
}

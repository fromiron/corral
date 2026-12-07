import {
  CompareLaunchRequest,
  type CompareLaunchResult,
  ContentHash,
  canonicalJson,
  Identifier,
  type PermissionMode,
} from '@corral/contracts';
import { sha256Hex } from '@corral/core';
import {
  Banner,
  BannerTitle,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogTitle,
  DialogTrigger,
  ModelSelect,
  profileChoices,
  Tooltip,
} from '@corral/react/components';
import { Split } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../../../projects.ts';
import { useServices } from '../../../services.tsx';
import type { ProfileInfo } from '../../useModels.ts';
import { newCommandId } from './send.ts';

interface PendingComparison {
  commandId: string;
  digest: string;
  modelProfiles: [string, string];
}

function readPendingComparisons(key: string | undefined): PendingComparison[] {
  const stored = key ? window.localStorage.getItem(key) : null;
  if (!stored) return [];
  const records = JSON.parse(stored) as PendingComparison[];
  if (
    !Array.isArray(records) ||
    records.some(
      (record) =>
        !Identifier.safeParse(record?.commandId).success ||
        !ContentHash.safeParse(record?.digest).success ||
        !CompareLaunchRequest.shape.modelProfiles.safeParse(record?.modelProfiles).success,
    )
  )
    throw new Error('invalid comparison recovery record');
  return records;
}

const modelKey = (choice: ProfileInfo) =>
  choice.provider && choice.modelId
    ? canonicalJson([choice.provider, choice.modelId])
    : choice.profileId;

export function CompareLaunch({
  sessionId,
  prompt,
  withAttachments,
  profiles,
  preferred,
  permissionMode,
  disabled,
}: {
  sessionId: string;
  prompt: string;
  withAttachments: boolean;
  profiles: ProfileInfo[] | null;
  preferred: string;
  permissionMode: PermissionMode | undefined;
  disabled: boolean;
}) {
  const t = useTranslations('Compare');
  const models = useTranslations('Composer');
  const { workspaces, workspaceId } = useServices();
  const choices = (profiles ?? []).filter((profile) => profile.available);
  const keys = new Map(choices.map((choice) => [choice.profileId, modelKey(choice)]));
  const hasTwoModels = new Set(keys.values()).size >= 2;
  const options = profileChoices(choices, {
    profiles: models('modelPicker.profiles'),
    unavailable: models('modelPicker.unavailable'),
  });
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<[string, string]>(['', '']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ key: string; result: CompareLaunchResult } | null>(null);
  const sending = useRef(false);
  const recoveryKey = workspaceId
    ? `corral:compare-recovery:v1:${encodeURIComponent(workspaceId)}:${encodeURIComponent(sessionId)}`
    : undefined;
  const requestFor = (modelProfiles: [string, string]) => ({
    prompt,
    modelProfiles,
    mode: 'live' as const,
    ...(permissionMode ? { permissionMode } : {}),
  });
  const digestFor = (profiles: [string, string]) => sha256Hex(canonicalJson(requestFor(profiles)));
  let pending: PendingComparison | undefined;
  try {
    pending = readPendingComparisons(recoveryKey).findLast(
      (record) => digestFor(record.modelProfiles) === record.digest,
    );
  } catch {
    pending = undefined;
  }
  const key = digestFor(selected);
  const result = receipt?.key === key ? receipt.result : null;
  const a = result?.sides[0].runId;
  const b = result?.sides[1].runId;
  const incompleteEntry = result?.sides.some((side) => side.entryError);
  const problem = withAttachments
    ? t('launchTextOnly')
    : prompt.length > 20_000
      ? t('launchPromptLimit')
      : null;
  const ready =
    !problem &&
    (pending?.digest === key ||
      (keys.has(selected[0]) &&
        keys.has(selected[1]) &&
        keys.get(selected[0]) !== keys.get(selected[1])));
  const launch = async () => {
    if (!workspaces?.compareLaunch || !ready || sending.current) return;
    let commandId: string;
    try {
      if (!recoveryKey) throw new Error('workspace identity unavailable');
      const records = readPendingComparisons(recoveryKey);
      const previous = records.find((record) => record.digest === key);
      commandId = previous?.commandId ?? newCommandId();
      if (!previous)
        window.localStorage.setItem(
          recoveryKey,
          JSON.stringify([...records, { commandId, digest: key, modelProfiles: selected }]),
        );
    } catch {
      setError(t('launchRecoveryUnavailable'));
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await workspaces.compareLaunch(sessionId, {
        ...requestFor(selected),
        commandId,
      });
      setReceipt({ key, result });
      projectsChanged();
      if (result.sides.every((side) => side.runId && !side.entryError)) {
        const remaining = readPendingComparisons(recoveryKey).filter(
          (record) => record.commandId !== commandId,
        );
        if (remaining.length) window.localStorage.setItem(recoveryKey, JSON.stringify(remaining));
        else window.localStorage.removeItem(recoveryKey);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('launchUnconfirmed'));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next, details) => {
        if (sending.current) {
          details.cancel();
          return;
        }
        if (next && !selected[0]) {
          const first = choices.find((choice) => choice.profileId === preferred) ?? choices[0];
          setSelected(
            pending?.modelProfiles ?? [
              first?.profileId ?? '',
              choices.find((choice) => modelKey(choice) !== (first ? modelKey(first) : undefined))
                ?.profileId ?? '',
            ],
          );
        }
        setOpen(next);
      }}
    >
      <Tooltip content={t('launch')}>
        <DialogTrigger
          aria-label={t('launch')}
          disabled={disabled || !prompt || (!hasTwoModels && !pending)}
          render={
            <Button type="button" variant="ghost" size="icon-compact">
              <Split />
            </Button>
          }
        />
      </Tooltip>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('launch')}</DialogTitle>
          <DialogDescription>{t('launchDescription')}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          {([0, 1] as const).map((index) => (
            <ModelSelect
              key={index}
              label={t(index === 0 ? 'firstModel' : 'secondModel')}
              value={selected[index]}
              options={options.filter(
                (option) => keys.get(option.id) !== keys.get(selected[index === 0 ? 1 : 0]),
              )}
              onValueChange={(id) => {
                setError(null);
                setSelected(index === 0 ? [id, selected[1]] : [selected[0], id]);
              }}
              disabled={busy}
            />
          ))}
          {problem || error ? (
            <Banner status="error" size="compact">
              <BannerTitle>{problem ?? error}</BannerTitle>
            </Banner>
          ) : null}
          {result && (!a || !b || incompleteEntry) ? (
            <ul aria-live="polite" className="flex flex-col gap-1 text-caption">
              {result.sides.map((side) => {
                const model =
                  choices.find((choice) => choice.profileId === side.modelProfile)?.label ??
                  side.modelProfile;
                const text = side.error
                  ? t('launchRefused', { model, message: side.error.message })
                  : side.entryError
                    ? t('launchEntryError', { model })
                    : t('launchStarted', { model });
                return (
                  <li
                    key={side.sessionId}
                    className={
                      side.error || side.entryError ? 'text-destructive' : 'text-muted-foreground'
                    }
                  >
                    {text}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {a && b ? (
            <Button variant="primary" render={<Link to="/compare" search={{ a, b }} />}>
              {t('launchOpen')}
            </Button>
          ) : null}
          {!a || !b || incompleteEntry ? (
            <Button
              variant={a && b ? 'secondary' : 'primary'}
              disabled={!ready || busy}
              loading={busy}
              onClick={() => void launch()}
            >
              {t(
                incompleteEntry && a && b
                  ? 'launchRetryEntries'
                  : busy
                    ? 'launchStarting'
                    : 'launchStart',
              )}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

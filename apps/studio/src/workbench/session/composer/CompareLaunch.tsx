import {
  type CompareLaunchResult,
  ContentHash,
  canonicalJson,
  Identifier,
  ModelChoice,
  type PermissionMode,
  type PlaybookPreference,
  type PlaybookSnapshot,
  type RunReference,
} from '@corral/contracts';
import { sha256Hex } from '@corral/core';
import { usePlaybookName } from '@corral/react';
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
  Tooltip,
} from '@corral/react/components';
import { Plus, Split, X } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { z } from 'zod';
import { projectsChanged } from '../../../projects.ts';
import { useServices } from '../../../services.tsx';
import { AutoModelMenu } from '../../AutoModelMenu.tsx';
import { useExternalAgents } from '../../automation.ts';
import { externalModelOptionId, useExternalModelOptions } from '../../externalModelOptions.ts';
import { PlaybookConditions } from '../../PlaybookConditions.tsx';
import type { ProfileInfo } from '../../useModels.ts';
import { readWorkspaceAgain } from '../../workspaceEvents.ts';
import { newCommandId } from './send.ts';

const pendingFields = { commandId: Identifier, digest: ContentHash };
const PendingComparisons = z.array(
  z.strictObject({ ...pendingFields, choices: z.array(ModelChoice).min(2) }),
);
type PendingComparison = z.infer<typeof PendingComparisons>[number];
type ComparisonSelection = { choices: ModelChoice[] };

function readPendingComparisons(key: string | undefined): PendingComparison[] {
  const stored = key ? window.localStorage.getItem(key) : null;
  return stored ? PendingComparisons.parse(JSON.parse(stored)) : [];
}

const modelKey = (choice: ProfileInfo) =>
  choice.provider && choice.modelId
    ? canonicalJson([choice.provider, choice.modelId])
    : choice.profileId;

const choiceId = ({ modelProfile, externalAgent }: ModelChoice) =>
  externalAgent
    ? externalModelOptionId(externalAgent.agentId, externalAgent.config?.model.value)
    : modelProfile;

export function CompareLaunch({
  sessionId,
  prompt,
  references,
  unresolved,
  playbook,
  snapshot,
  loadingPlaybook,
  profiles,
  preferred,
  permissionMode,
  disabled,
}: {
  sessionId: string;
  prompt: string;
  references: RunReference[];
  unresolved: boolean;
  playbook?: PlaybookPreference | undefined;
  snapshot: PlaybookSnapshot | null;
  loadingPlaybook: boolean;
  profiles: ProfileInfo[] | null;
  preferred: string;
  permissionMode: PermissionMode | undefined;
  disabled: boolean;
}) {
  const t = useTranslations('Compare');
  const ta = useTranslations('Attempts');
  const tb = useTranslations('Playbooks');
  const title = usePlaybookName();
  const { workspaces, workspaceId } = useServices();
  const connected = (profiles ?? []).filter((profile) => profile.available);
  const agents = useExternalAgents().value?.agents ?? [];
  const { options: externals } = useExternalModelOptions(agents);
  const choices = [
    ...connected.map((profile) => ({
      id: profile.profileId,
      model: modelKey(profile),
      choice: { modelProfile: profile.profileId },
    })),
    ...externals
      .filter(({ option }) => !option.disabled)
      .map(({ option, choice }) => ({
        id: option.id,
        model: option.id,
        choice: { modelProfile: preferred || 'external', externalAgent: choice },
      })),
  ];
  const selectable = new Set(choices.map(({ id }) => id));
  const [openField, setOpenField] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<ModelChoice[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ key: string; result: CompareLaunchResult } | null>(null);
  const sending = useRef(false);
  const recoveryKey = workspaceId
    ? `corral:compare-recovery:v2:${encodeURIComponent(workspaceId)}:${encodeURIComponent(sessionId)}`
    : undefined;
  const { reviewer, ...book } = playbook ?? {};
  const requestFor = (selection: ComparisonSelection) => ({
    prompt,
    ...selection,
    mode: 'live' as const,
    ...(permissionMode ? { permissionMode } : {}),
    ...(references.length ? { references } : {}),
    ...('kind' in book ? { playbook: book } : {}),
    ...(reviewer ? { reviewer } : {}),
  });
  const digestFor = (selection: ComparisonSelection) =>
    sha256Hex(canonicalJson(requestFor(selection)));
  let pending: PendingComparison | undefined;
  try {
    pending = readPendingComparisons(recoveryKey).findLast(
      (record) => digestFor({ choices: record.choices }) === record.digest,
    );
  } catch {
    pending = undefined;
  }
  const selection = { choices: selected };
  const key = digestFor(selection);
  const result = receipt?.key === key ? receipt.result : null;
  const unstarted = result?.sides.filter((side) => !side.runId).length;
  const allStarted = unstarted === 0;
  const incompleteEntry = result?.sides.some((side) => side.entryError);
  const action = busy
    ? t('launchStarting')
    : !result
      ? t('launchStart', { count: selected.length })
      : incompleteEntry
        ? t(allStarted ? 'launchRetryEntries' : 'launchRetryIncomplete')
        : t('launchRetryUnstarted', { count: unstarted ?? 0 });
  const problem = unresolved
    ? t('launchUnresolved')
    : prompt.length > 20_000
      ? t('launchPromptLimit')
      : null;
  const ready =
    !problem &&
    (pending?.digest === key ||
      (selected.length >= 2 && selected.every((choice) => selectable.has(choiceId(choice)))));
  const fallback = choices.find((choice) => choice.id === preferred) ?? choices[0];
  const second = choices.find((choice) => choice.model !== fallback?.model);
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
          JSON.stringify([...records, { commandId, digest: key, ...selection }]),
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
        ...requestFor(selection),
        commandId,
      });
      setReceipt({ key, result });
      projectsChanged();
      readWorkspaceAgain();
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
        if (next && !selected.length)
          setSelected(
            pending
              ? pending.choices
              : fallback
                ? [fallback.choice, second?.choice ?? fallback.choice]
                : [],
          );
        if (!next) setOpenField(null);
        setOpen(next);
      }}
    >
      <Tooltip content={ta('launch')}>
        <DialogTrigger
          aria-label={ta('launch')}
          disabled={disabled || !prompt || (!choices.length && !pending)}
          render={
            <Button type="button" variant="ghost" size="icon-compact">
              <Split />
            </Button>
          }
        />
      </Tooltip>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{ta('launch')}</DialogTitle>
          <DialogDescription>{t('launchDescription')}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          {snapshot ? (
            <div className="grid min-w-0 gap-1 wrap-anywhere">
              <strong>{title(snapshot)}</strong>
              <PlaybookConditions book={snapshot} reviewer={reviewer} profiles={profiles} />
            </div>
          ) : playbook ? (
            <span role="status" className="text-caption">
              {tb(loadingPlaybook ? 'loadingLibrary' : 'missing')}
            </span>
          ) : null}
          {selected.map((value, index) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: a model may be chosen twice
              key={index}
              data-compare-model
              className="flex min-w-0 items-end gap-1"
            >
              <AutoModelMenu
                field={{ kind: 'compare', label: t('launchModel', { index: index + 1 }) }}
                value={value}
                profiles={connected}
                agents={agents}
                open={openField === index}
                onOpenChange={(open) =>
                  setOpenField((at) => (open ? index : at === index ? null : at))
                }
                showReasoning
                onChange={(choice) => {
                  setError(null);
                  setSelected(selected.map((item, at) => (at === index ? choice : item)));
                }}
                disabled={busy}
              />
              {selected.length > 2 ? (
                <Tooltip content={t('launchRemove', { index: index + 1 })}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-compact"
                    aria-label={t('launchRemove', { index: index + 1 })}
                    disabled={busy}
                    onClick={() => setSelected(selected.filter((_item, at) => at !== index))}
                  >
                    <X />
                  </Button>
                </Tooltip>
              ) : null}
            </div>
          ))}
          <Button
            type="button"
            variant="tertiary"
            size="compact"
            className="self-start"
            disabled={busy || !fallback}
            onClick={() => fallback && setSelected([...selected, fallback.choice])}
          >
            <Plus />
            {t('launchAdd')}
          </Button>
          {problem || error ? (
            <Banner status="error" size="compact">
              <BannerTitle>{problem ?? error}</BannerTitle>
            </Banner>
          ) : null}
          {result && (!allStarted || incompleteEntry) ? (
            <ul aria-live="polite" className="flex flex-col gap-1 text-caption">
              {result.sides.map((side) => {
                const model = side.externalAgent
                  ? [side.externalAgent.name, side.externalAgent.modelId]
                      .filter(Boolean)
                      .join(' · ')
                  : (connected.find((choice) => choice.profileId === side.modelProfile)?.label ??
                    side.modelProfile);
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
          {result?.groupId ? (
            <Button
              variant="primary"
              render={<Link to="/compare" search={{ session: sessionId, group: result.groupId }} />}
            >
              {t('launchOpen')}
            </Button>
          ) : null}
          {!allStarted || incompleteEntry ? (
            <Button
              variant={result ? 'secondary' : 'primary'}
              disabled={!ready || busy || (!!playbook && !snapshot && !pending)}
              loading={busy}
              onClick={() => void launch()}
            >
              {action}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

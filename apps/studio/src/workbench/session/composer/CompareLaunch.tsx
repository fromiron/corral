import {
  type CompareLaunchRequest,
  type CompareLaunchResult,
  canonicalJson,
  type PermissionMode,
} from '@corral/contracts';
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
import { createPendingSessionCommands } from '../../../pendingCommands.ts';
import { projectsChanged } from '../../../projects.ts';
import { useServices } from '../../../services.tsx';
import type { ProfileInfo } from '../../useModels.ts';
import { commandFor, newCommandId, type PendingCommand } from './send.ts';

const pendingComparisons = createPendingSessionCommands();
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
  const scope = `${workspaceId ?? ''}:${sessionId}`;
  const pending = useRef<PendingCommand | null>(pendingComparisons.get(scope) ?? null);
  const input = {
    prompt,
    modelProfiles: selected,
    mode: 'live' as const,
    ...(permissionMode ? { permissionMode } : {}),
  };
  const key = canonicalJson(input);
  const result = receipt?.key === key ? receipt.result : null;
  const a = result?.sides[0].runId;
  const b = result?.sides[1].runId;
  const problem = withAttachments
    ? t('launchTextOnly')
    : prompt.length > 20_000
      ? t('launchPromptLimit')
      : null;
  const ready =
    !problem &&
    keys.has(selected[0]) &&
    keys.has(selected[1]) &&
    keys.get(selected[0]) !== keys.get(selected[1]);
  const launch = async () => {
    if (!workspaces?.compareLaunch || !ready || sending.current) return;
    const request: CompareLaunchRequest = {
      ...input,
      commandId: commandFor(
        { sessionId: scope, store: pendingComparisons, pending, newId: newCommandId, sending },
        key,
      ),
    };
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await workspaces.compareLaunch(sessionId, request);
      setReceipt({ key, result });
      if (result.sides.every((side) => side.runId)) pendingComparisons.delete(scope);
      projectsChanged();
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
          setSelected([
            first?.profileId ?? '',
            choices.find((choice) => modelKey(choice) !== (first ? modelKey(first) : undefined))
              ?.profileId ?? '',
          ]);
        }
        setOpen(next);
      }}
    >
      <Tooltip content={t('launch')}>
        <DialogTrigger
          aria-label={t('launch')}
          disabled={disabled || !prompt || !hasTwoModels}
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
          {result && (!a || !b) ? (
            <ul aria-live="polite" className="flex flex-col gap-1 text-caption">
              {result.sides.map((side) => (
                <li
                  key={side.sessionId}
                  className={side.error ? 'text-destructive' : 'text-muted-foreground'}
                >
                  {side.error
                    ? t('launchRefused', {
                        model:
                          choices.find((choice) => choice.profileId === side.modelProfile)?.label ??
                          side.modelProfile,
                        message: side.error.message,
                      })
                    : t('launchStarted', {
                        model:
                          choices.find((choice) => choice.profileId === side.modelProfile)?.label ??
                          side.modelProfile,
                      })}
                </li>
              ))}
            </ul>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {a && b ? (
            <Button variant="primary" render={<Link to="/compare" search={{ a, b }} />}>
              {t('launchOpen')}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!ready || busy}
              loading={busy}
              onClick={() => void launch()}
            >
              {t(busy ? 'launchStarting' : 'launchStart')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

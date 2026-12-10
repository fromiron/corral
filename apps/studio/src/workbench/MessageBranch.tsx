import { ApiError } from '@corral/client';
import { type MessageBranchPreview, SESSION_TITLE_MAX } from '@corral/contracts';
import { Button, Menu, MenuPopup, MenuTrigger, Tooltip } from '@corral/react/components';
import { GitBranch, Play } from '@corral/react/icons';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import {
  type BranchActionProps,
  BranchDraftAction,
  BranchFileChoice,
} from './BranchDraftAction.tsx';
import { holderKind } from './refusal.ts';

const SETUP_RETRY_MS = 2000;
const SETUP_WAIT_MS = 300_000;
const TITLE_REQUEST_MAX = 48;

type Way = 'then' | 'now';
type Checked = Record<Way, MessageBranchPreview | null>;

function branchSetup(failure: unknown) {
  return (
    failure instanceof ApiError &&
    failure.code === 'RUN_ALREADY_ACTIVE' &&
    failure.owner?.kind === 'operation' &&
    failure.owner.operationKind === 'setup' &&
    failure.owner.state === 'active'
  );
}

type RerunProps = { runId: string; request: string; disabled: boolean };

export function MessageBranch(props: RerunProps | BranchActionProps) {
  return 'anchor' in props ? <BranchDraftAction {...props} /> : <RerunRequest {...props} />;
}

function RerunRequest({ runId, request, disabled }: RerunProps) {
  const t = useTranslations('MessageBranch');
  const text = useTranslations();
  const { workspaces, mode } = useServices();
  const navigate = useNavigate(),
    router = useRouter();
  const [open, setOpen] = useState(false),
    [checked, setChecked] = useState<Checked | null>(null),
    [busy, setBusy] = useState<'starting' | 'setup' | null>(null),
    [error, setError] = useState<string | null>(null),
    [crewClosed, setCrewClosed] = useState(false);
  const reasonId = useId();
  const asked = useRef(0);
  const held = useRef(new Map<string, string>());
  if (mode !== 'server' || !workspaces) return null;
  const point = (way: Way) => ({
    sourceRunId: runId,
    requestStart: true as const,
    contextOnly: way === 'now',
  });
  const check = () => {
    const turn = ++asked.current;
    setChecked(null);
    const read = (way: Way) => workspaces.branchPreview(point(way)).catch(() => null);
    void Promise.all([read('then'), read('now')]).then(([then, now]) => {
      if (asked.current === turn) setChecked({ then, now });
    });
  };
  const run = async (way: Way, preview: MessageBranchPreview) => {
    const prefix = t('title', { request: '' });
    const first = request.trim().split('\n')[0]?.trim() ?? '';
    const line =
      first.length > TITLE_REQUEST_MAX ? `${first.slice(0, TITLE_REQUEST_MAX).trimEnd()}…` : first;
    const key = `${way}:${preview.hash}`;
    const place = globalThis.location?.pathname;
    const send = {
      ...point(way),
      expectedHash: preview.hash,
      commandId: held.current.get(key) ?? newCommandId(),
      title: `${prefix}${line}`.slice(0, SESSION_TITLE_MAX).trim() || prefix.trim(),
    };
    setBusy('starting');
    setError(null);
    let answered = false;
    try {
      let result = null;
      for (let waited = 0; !result; waited += SETUP_RETRY_MS) {
        try {
          result = await workspaces.branchMessage(send);
        } catch (failure) {
          if (!branchSetup(failure) || waited >= SETUP_WAIT_MS) throw failure;
          setBusy('setup');
          await new Promise((resolve) => setTimeout(resolve, SETUP_RETRY_MS));
        }
      }
      answered = true;
      held.current.delete(key);
      if (!result.runId || !result.sessionId) throw new Error(t('unavailable'));
      projectsChanged();
      await router.invalidate();
      if (globalThis.location?.pathname !== place) return;
      await navigate({
        to: '/sessions/$sessionId',
        params: { sessionId: result.sessionId },
        search: { panel: 'run', run: result.runId, view: 'run' },
      });
    } catch (failure) {
      const waiting = failure instanceof ApiError && failure.code === 'RUN_ALREADY_ACTIVE';
      const unconfirmed =
        !(failure instanceof ApiError) ||
        failure.code === 'UNKNOWN' ||
        failure.code === 'STORAGE_UNAVAILABLE' ||
        failure.code === 'REQUEST_OUTCOME_UNKNOWN';
      if (!answered && (waiting || unconfirmed)) held.current.set(key, send.commandId);
      else held.current.delete(key);
      const owner = waiting ? failure.owner : undefined;
      if (branchSetup(failure)) setError(t('setup'));
      else if (owner?.kind === 'run' && owner.state === 'active') setError(t('activeRun'));
      else if (owner) setError(text(`Refusal.${holderKind(owner)}`));
      else if (unconfirmed)
        setError(answered ? t('unavailable') : text('Compare.launchUnconfirmed'));
      else if (failure.code === 'GRAPH_INVALID') setCrewClosed(true);
      else if (t.has(`refused.${failure.code}`)) setError(t(`refused.${failure.code}`));
      else if (text.has(`Failure.code.${failure.code}`))
        setError(text(`Failure.code.${failure.code}`));
      else setError(text('Refusal.other'));
      check();
      setOpen(true);
    } finally {
      setBusy(null);
    }
  };
  const closed = (way: Way) =>
    !checked
      ? t('checking')
      : !checked[way]
        ? t('unavailable')
        : way === 'then' && checked.then?.kind !== 'checkpoint'
          ? t('then.none')
          : null;
  const said = crewClosed ? t('refused.GRAPH_INVALID') : error;
  const row = (way: Way, icon: typeof Play) => {
    const reason = closed(way);
    const preview = checked?.[way];
    return crewClosed ? (
      <BranchFileChoice way={way} icon={icon} disabled aria-describedby={reasonId} />
    ) : (
      <BranchFileChoice
        way={way}
        icon={icon}
        disabled={!!reason}
        description={reason ?? t(`${way}.detail`)}
        onClick={() => {
          if (!reason && preview) void run(way, preview);
        }}
      />
    );
  };
  return (
    <>
      <Menu
        open={open}
        onOpenChange={(next) => {
          if (next) check();
          else setError(null);
          setOpen(next);
        }}
      >
        <Tooltip content={t('requestOpen')}>
          <MenuTrigger
            render={
              <Button
                size="icon"
                variant="ghost"
                aria-label={t('requestOpen')}
                disabled={disabled}
                loading={!!busy}
              />
            }
          >
            <GitBranch />
          </MenuTrigger>
        </Tooltip>
        <MenuPopup align="end" className="w-[300px]">
          {said ? (
            <p id={reasonId} role="alert" className="px-2 py-1.5 text-caption text-danger">
              {said}
            </p>
          ) : null}
          {row('then', GitBranch)}
          {row('now', Play)}
        </MenuPopup>
      </Menu>
      {busy === 'setup' ? (
        <span role="status" className="text-caption text-muted-foreground">
          {t('setup')}
        </span>
      ) : null}
    </>
  );
}

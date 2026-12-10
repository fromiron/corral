import { ApiError, type ConversationBranchesApi } from '@corral/client';
import {
  type BranchMessageAnchor,
  type OpenBranchDraft,
  SESSION_TITLE_MAX,
} from '@corral/contracts';
import { Button, Menu, MenuItem, MenuPopup, MenuTrigger, Tooltip } from '@corral/react/components';
import { GitBranch, Pencil } from '@corral/react/icons';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { type ComponentProps, useContext, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { projectsChanged } from '../projects.ts';
import { useServices } from '../services.tsx';
import { newCommandId } from '../sessionActions.ts';
import { BranchConversation, rememberOpenedBranch, useBranchPoints } from './branchData.ts';
import { holderKind } from './refusal.ts';

type Way = 'then' | 'now';

export function BranchFileChoice({
  way,
  ...props
}: Omit<ComponentProps<typeof MenuItem>, 'children'> & { way: Way }) {
  const t = useTranslations('MessageBranch');
  return (
    <MenuItem {...props} aria-label={t(`${way}.label`)}>
      {t(`${way}.label`)}
    </MenuItem>
  );
}

export interface BranchActionProps {
  sessionId: string;
  anchor: BranchMessageAnchor;
}

export function BranchDraftAction(props: BranchActionProps) {
  const source = useContext(BranchConversation);
  return source ? <AvailableBranchAction {...props} api={source.api} title={source.title} /> : null;
}

function AvailableBranchAction({
  sessionId,
  anchor,
  api,
  title,
}: BranchActionProps & { api: ConversationBranchesApi; title: string }) {
  const { transport } = useServices();
  const t = useTranslations('ConversationBranch');
  const shared = useTranslations();
  const navigate = useNavigate();
  const router = useRouter();
  const [revision, setRevision] = useState(0);
  const read = useBranchPoints(sessionId, anchor.runId, revision);
  const point = read.value?.[anchor.kind];
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const commands = useRef(new Map<string, OpenBranchDraft>());
  const trigger = useRef<HTMLButtonElement>(null);
  const refusal = useRef<HTMLSpanElement>(null);
  const label = t(anchor.kind === 'request' ? 'edit' : 'here');
  const Icon = anchor.kind === 'request' ? Pencil : GitBranch;
  const available =
    point?.anchor.kind === anchor.kind &&
    (anchor.kind === 'request' ||
      (point.anchor.kind === 'answer' &&
        point.anchor.artifactVersionId === anchor.artifactVersionId));
  async function open(files: NonNullable<OpenBranchDraft['files']>) {
    if (!available || busy) return;
    const sourcePath = globalThis.location.pathname;
    const key = JSON.stringify([sessionId, anchor, files]);
    const suffix = t('title', { title: '' });
    const name = title
      .slice(0, SESSION_TITLE_MAX - suffix.length)
      .replace(/[\uD800-\uDBFF]$/u, '')
      .trimEnd();
    const command = commands.current.get(key) ?? {
      commandId: newCommandId(),
      anchor,
      files,
      title: t('title', { title: name }),
    };
    commands.current.set(key, command);
    setBusy(true);
    setError(null);
    try {
      const child = await api.open(sessionId, command);
      rememberOpenedBranch(transport, child);
      projectsChanged();
      await router.invalidate();
      if (globalThis.location.pathname === sourcePath)
        await navigate({
          to: '/sessions/$sessionId',
          params: { sessionId: child.sessionId },
          search: { compose: true },
        });
      commands.current.delete(key);
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : null;
      if (
        code &&
        ![
          'RUN_ALREADY_ACTIVE',
          'UNKNOWN',
          'STORAGE_UNAVAILABLE',
          'REQUEST_OUTCOME_UNKNOWN',
        ].includes(code)
      )
        commands.current.delete(key);
      if (code === 'REVISION_CONFLICT' && files.kind === 'checkpoint')
        setError(t('checkpointChanged'));
      else if (code === 'TARGET_NOT_FOUND') setError(t('pointGone'));
      else if (code === 'REPOSITORY_TRUST_REQUIRED') setError(shared('Files.notTrusted'));
      else if (failure instanceof ApiError && failure.owner)
        setError(shared(`Refusal.${holderKind(failure.owner)}`));
      else if (code && shared.has(`Failure.code.${code}`)) setError(shared(`Failure.code.${code}`));
      else setError(t('failed'));
      if (code === 'TARGET_NOT_FOUND' || code === 'REVISION_CONFLICT') setRevision((n) => n + 1);
      requestAnimationFrame(() => {
        const focus = trigger.current?.disabled ? refusal.current : trigger.current;
        focus?.focus({ preventScroll: true });
      });
    } finally {
      setBusy(false);
    }
  }
  if (!available && !error) return null;
  const disabled = busy || !available || read.state !== 'ready';
  const button = (
    <Button ref={trigger} size="icon" variant="ghost" aria-label={label} disabled={disabled} />
  );
  return (
    <>
      {point?.checkpoint ? (
        <Menu>
          <Tooltip content={label}>
            <MenuTrigger render={button}>
              <Icon />
            </MenuTrigger>
          </Tooltip>
          <MenuPopup align="end">
            <BranchFileChoice way="now" onClick={() => void open({ kind: 'current' })} />
            <BranchFileChoice
              way="then"
              onClick={() => {
                const checkpoint = point.checkpoint;
                if (checkpoint)
                  void open({
                    kind: 'checkpoint',
                    checkpointId: checkpoint.checkpointId,
                    manifestHash: checkpoint.manifestHash,
                  });
              }}
            />
          </MenuPopup>
        </Menu>
      ) : (
        <Tooltip content={label}>
          <Button
            ref={trigger}
            size="icon"
            variant="ghost"
            aria-label={label}
            disabled={disabled}
            onClick={() => void open({ kind: 'current' })}
          >
            <Icon />
          </Button>
        </Tooltip>
      )}
      {busy ? (
        <span role="status" className="sr-only">
          {t('opening')}
        </span>
      ) : null}
      {error ? (
        <span role="alert" ref={refusal} tabIndex={-1} className="text-caption text-danger">
          {error}
        </span>
      ) : null}
    </>
  );
}

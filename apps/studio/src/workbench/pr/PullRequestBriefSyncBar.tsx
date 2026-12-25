import { ApiError } from '@corral/client';
import { canonicalJson, type PullRequestDetail } from '@corral/contracts';
import { locatePrBlock, type WorkSession } from '@corral/core';
import { Button, fontWeights } from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useSettingsNavigation } from '../navigation.ts';
import { newId } from '../PullRequestDialog.tsx';
import type { Comparison } from './comparison.ts';

export function PullRequestBriefSyncBar({
  detail,
  context,
  session,
  reload,
}: {
  detail: PullRequestDetail;
  context: Comparison;
  session: WorkSession;
  reload: () => void;
}) {
  const t = useTranslations('PrPanel'),
    p = useTranslations('PullRequests');
  const locale = useLocale();
  const disclosure = useId();
  const navigation = useSettingsNavigation();
  const { workspaces, workspaceId } = useServices();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { sync, repository, number, headSha, pr } = detail;
  const { identity } = context;
  const markers = locatePrBlock(detail.body).kind;
  const attach =
    markers === 'none' &&
    sync.status === 'no_markers' &&
    sync.action === 'attach' &&
    !!workspaces?.addPullRequestEvidenceBlock;
  const refresh = markers === 'one' && sync.status === 'stale' && sync.action === 'refresh';
  const enabled = identity && pr.state === 'open' && (attach || refresh);
  const write = async () => {
    if (!enabled || busy || !workspaces) return;
    setBusy(true);
    setFailed(false);
    try {
      if (attach) await workspaces.addPullRequestEvidenceBlock?.(session.sessionId, number);
      else {
        const request = {
          expectedRepository: repository,
          number,
          branch: pr.headRefName,
          expectedHeadSha: headSha,
          comparisonIdentity: identity,
        };
        const key =
          'corral:pr-refresh:' + canonicalJson([workspaceId ?? '', session.sessionId, request]);
        const operationId = sessionStorage.getItem(key) ?? newId('pr');
        sessionStorage.setItem(key, operationId);
        try {
          await workspaces.refreshPullRequestEvidenceBlock(session.sessionId, {
            ...request,
            operationId,
          });
          sessionStorage.removeItem(key);
        } catch (error) {
          if (error instanceof ApiError && error.code === 'REVISION_CONFLICT')
            sessionStorage.removeItem(key);
          throw error;
        }
      }
      reload();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-surface-3 px-3 py-1.5 text-caption">
      <div className="min-w-0 flex-1 basis-40 break-keep">
        <span style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('body')} · {t(sync.status === 'stale' ? 'outdated' : sync.status)}
        </span>{' '}
        <span className="text-muted-foreground">
          {sync.reason === 'unlinked'
            ? t('unlinked')
            : sync.reason === 'comparison_changed'
              ? t('mismatch')
              : sync.reason === 'comparison_unavailable'
                ? t('unavailable')
                : sync.reason === 'read_only'
                  ? t('readOnly')
                  : locale === 'ko'
                    ? t(`reason.${sync.status}`)
                    : sync.reason}
        </span>
      </div>
      <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
        {enabled ? (
          <Button
            variant="tertiary"
            className="px-2"
            aria-describedby={disclosure}
            disabled={busy}
            onClick={() => void write()}
          >
            {attach ? p('addEvidenceBlock') : t('refresh')}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          className="px-2"
          render={<Link {...navigation.link('project', session.projectId, 'row:pull-requests')} />}
        >
          {t('settings')}
        </Button>
      </div>
      {enabled ? (
        <p id={disclosure} className="w-full break-keep text-micro text-muted-foreground">
          {t('race')}
        </p>
      ) : null}
      {failed ? (
        <span role="alert" className="text-destructive">
          {t('writeFailed')}
        </span>
      ) : null}
    </div>
  );
}

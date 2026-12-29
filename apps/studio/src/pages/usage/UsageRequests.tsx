import type { ModelsApi } from '@corral/client';
import type { ModelAttemptPage } from '@corral/contracts';
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@corral/react/components';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';

const COLUMNS = ['request', 'status', 'input', 'output', 'cache', 'cost'] as const;

export function UsageRequests({ models }: { models: ModelsApi }) {
  const t = useTranslations('ModelUsage');
  const format = useFormatter();
  const [page, setPage] = useState<ModelAttemptPage | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const load = useCallback(
    async (before?: number) => {
      request.current?.abort();
      const controller = new AbortController();
      request.current = controller;
      setBusy(true);
      setError(false);
      try {
        const next = await models.requests(
          { ...(before === undefined ? {} : { before }), limit: 50 },
          controller.signal,
        );
        if (!controller.signal.aborted)
          setPage((previous) => ({
            items: before === undefined ? next.items : [...(previous?.items ?? []), ...next.items],
            nextCursor: next.nextCursor,
          }));
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (request.current === controller) setBusy(false);
      }
    },
    [models],
  );
  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, [load]);
  const count = (value: number | null) => (value === null ? t('unknown') : format.number(value));
  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      {error ? (
        <p role="alert" className="flex flex-wrap items-center gap-3 text-body text-destructive">
          {t('failed')}
          <Button variant="tertiary" size="compact" disabled={busy} onClick={() => void load()}>
            {t('refresh')}
          </Button>
        </p>
      ) : null}
      {busy && !page ? (
        <p role="status" className="text-body text-muted-foreground">
          {t('loading')}
        </p>
      ) : null}
      {page?.items.length === 0 ? (
        <p className="text-body text-muted-foreground">{t('empty')}</p>
      ) : null}
      {page?.items.length ? (
        <div className="settings-box w-full overflow-x-auto">
          <Table aria-label={t('heading')} className="w-full tabular-nums">
            <TableHeader>
              <TableRow>
                {COLUMNS.map((key) => (
                  <TableHead
                    key={key}
                    className={key === 'request' || key === 'status' ? undefined : 'text-right'}
                  >
                    {t(key)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.items.map((row, index) => (
                <TableRow key={row.attemptId} index={index}>
                  <TableCell className="min-w-40 whitespace-normal [overflow-wrap:anywhere]">
                    <div className="text-foreground">{row.modelId}</div>
                    <div className="text-caption text-muted-foreground">
                      {t(`purpose.${row.intent.purpose}`)} ·{' '}
                      {format.dateTime(new Date(row.startedAt), {
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                    </div>
                  </TableCell>
                  <TableCell>{t(`state.${row.status}`)}</TableCell>
                  <TableCell className="text-right">{count(row.usage.inputTokens)}</TableCell>
                  <TableCell className="text-right">{count(row.usage.outputTokens)}</TableCell>
                  <TableCell className="text-right">{count(row.usage.cacheReadTokens)}</TableCell>
                  <TableCell className="text-right">
                    {row.usage.costStatus === 'subscription'
                      ? t('subscription')
                      : row.usage.costUsd === null
                        ? t('unknown')
                        : t(
                            row.usage.costStatus === 'estimated' ? 'estimatedCost' : 'reportedCost',
                            {
                              value: format.number(row.usage.costUsd, {
                                style: 'currency',
                                currency: 'USD',
                                maximumFractionDigits: 6,
                              }),
                            },
                          )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {page?.nextCursor != null ? (
        <Button
          variant="tertiary"
          size="compact"
          disabled={busy}
          onClick={() => {
            if (page.nextCursor != null) void load(page.nextCursor);
          }}
        >
          {t('more')}
        </Button>
      ) : null}
    </div>
  );
}

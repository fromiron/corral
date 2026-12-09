import { canReadArtifactBody, type RunProjection } from '@corral/core';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import {
  type DefaultPath,
  type DefaultPathRecord,
  defaultPathSentence,
} from '../run/default-path.ts';
import { Button, cn, DisclosureChevron, focusRing, fontWeights, MetaDot } from './index.ts';

export function useDefaultPathText(): (reasonCode: string) => string {
  const t = useTranslations('Events');
  return (reasonCode) => t(`defaultPath.${defaultPathSentence(reasonCode)}`);
}

export function DefaultPathSummary({
  paths,
  open,
  controls,
  onToggle,
  className,
}: {
  paths: readonly DefaultPath[];
  open: boolean;
  controls: string;
  onToggle: () => void;
  className?: string;
}) {
  const t = useTranslations('DefaultPath');
  const say = useDefaultPathText();
  const sole = paths.length === 1 ? paths[0] : undefined;
  return (
    <button
      type="button"
      data-default-path-line
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className={cn(
        'flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 overflow-hidden whitespace-nowrap rounded-sm text-left text-muted-foreground hover:text-foreground',
        focusRing,
        className,
      )}
    >
      <span className="shrink-0">{t('label')}</span>
      {sole ? (
        open ? null : (
          <>
            <MetaDot />
            <span className="min-w-0 truncate">{say(sole.record.reasonCode)}</span>
          </>
        )
      ) : (
        <>
          <MetaDot />
          <span className="shrink-0">{t('count', { count: paths.length })}</span>
        </>
      )}
      <DisclosureChevron open={open} size={12} className="shrink-0 text-current" />
    </button>
  );
}

export function DefaultPathLines({
  id,
  labelledBy,
  paths,
  nodeLabel,
  action,
  className,
}: {
  id?: string;
  labelledBy?: string;
  paths: readonly DefaultPath[];
  nodeLabel: (nodeId: string) => string;
  action?: (path: DefaultPath) => ReactNode;
  className?: string;
}) {
  const t = useTranslations('DefaultPath');
  const say = useDefaultPathText();
  return (
    <ul
      id={id}
      aria-labelledby={labelledBy}
      data-default-paths
      className={cn('flex min-w-0 flex-col gap-1.5', className)}
    >
      {paths.map((path) => (
        <li
          key={path.eventId}
          className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-muted-foreground"
        >
          <bdi
            className="text-foreground [overflow-wrap:anywhere]"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {nodeLabel(path.record.nodeId)}
          </bdi>
          <span className="min-w-0 text-foreground [overflow-wrap:anywhere]">
            {say(path.record.reasonCode)}
          </span>
          {path.count > 1 ? (
            <span className="shrink-0 tabular-nums">{t('times', { count: path.count })}</span>
          ) : null}
          {action?.(path)}
        </li>
      ))}
    </ul>
  );
}

export function DefaultPathEvidence({
  refs,
  projection,
  current,
  onOpenArtifact,
}: {
  refs: DefaultPathRecord['evidenceRefs'];
  projection: RunProjection | null;
  current: RunProjection | null;
  onOpenArtifact?: ((artifactVersionId: string) => void) | undefined;
}) {
  const t = useTranslations('RunFlow');
  const named = refs.flatMap((ref) => {
    const artifact = projection?.artifacts[ref.id];
    return artifact ? [{ ref, name: `${artifact.name} v${artifact.version}` }] : [];
  });
  const counted = new Map<string, number>();
  for (const ref of refs) {
    if (named.some((item) => item.ref === ref)) continue;
    counted.set(ref.kind, (counted.get(ref.kind) ?? 0) + 1);
  }
  return (
    <section aria-label={t('evidence')} className="grid gap-1" data-testid="default-path-evidence">
      <h5 className="text-caption text-muted-foreground">{t('evidence')}</h5>
      <ul className="grid gap-0.5">
        {named.map(({ ref, name }) => (
          <li
            key={`${ref.kind}:${ref.id}`}
            className="flex min-w-0 flex-wrap items-center justify-between gap-x-2"
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {t(`evidenceKind.${ref.kind}`)} · <bdi>{name}</bdi>
            </span>
            {onOpenArtifact && canReadArtifactBody(current, ref.id) ? (
              <Button type="button" variant="secondary" onClick={() => onOpenArtifact(ref.id)}>
                {t('open', { name })}
              </Button>
            ) : null}
          </li>
        ))}
        {[...counted].map(([kind, count]) => (
          <li key={kind} className="tabular-nums">
            {t(`evidenceKind.${kind}`)}
            {count > 1 ? ` · ${count}` : ''}
          </li>
        ))}
      </ul>
    </section>
  );
}

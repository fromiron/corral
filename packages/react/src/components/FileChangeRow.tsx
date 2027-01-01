import type { BundleChange } from '@corral/contracts';
import { useTranslations } from 'use-intl';
import { Check, ChevronRight, Eye } from '../icons.ts';
import { cn } from '../lib/utils.ts';
import { Badge } from './ui/badge.tsx';
import { Button, type ButtonProps } from './ui/button.tsx';

export type ChangedFile = Pick<
  BundleChange,
  'path' | 'status' | 'additions' | 'deletions' | 'binary'
> & { provenance?: BundleChange['provenance'] | undefined; commandWindow?: true };

export function ChangeOriginMark({
  provenance,
  commandWindow,
}: {
  commandWindow?: boolean | undefined;
  provenance: Exclude<BundleChange['provenance'], 'managed_agent'>;
}) {
  const t = useTranslations('Files');
  const key = commandWindow && provenance === 'mixed' ? 'commandWindow' : provenance;
  return (
    <Badge
      size="compact"
      variant="dot"
      color={provenance === 'mixed' || provenance === 'unknown' ? 'amber' : 'gray'}
      className="border-border text-muted-foreground @max-[19rem]/file:h-auto @max-[19rem]/file:min-h-5 @max-[19rem]/file:whitespace-normal @max-[19rem]/file:py-0.5"
      title={t(`provenance.${key}`)}
    >
      {t(`provenanceMark.${key}`)}
    </Badge>
  );
}

const STATUS_MARKS: Partial<Record<ChangedFile['status'], { letter: string; tone: string }>> = {
  added: { letter: 'A', tone: 'text-success' },
  deleted: { letter: 'D', tone: 'text-destructive' },
  type_changed: { letter: 'T', tone: 'text-muted-foreground' },
};

export function FileChangeRow({
  file,
  whole = true,
  selected = false,
  reviewed = false,
  read = false,
  reserveReviewMark = true,
  unmarked = false,
  disclosed,
  offscreen = false,
  onChoose,
  className,
  ...rest
}: {
  file: ChangedFile;
  whole?: boolean;
  selected?: boolean;
  reviewed?: boolean;
  read?: boolean;
  reserveReviewMark?: boolean;
  unmarked?: boolean;
  disclosed?: boolean | undefined;
  offscreen?: boolean;
  onChoose?: (path: string) => void;
} & Omit<ButtonProps, 'children' | 'onClick' | 'variant' | 'title'>) {
  const t = useTranslations('Files');
  const cut = file.path.lastIndexOf('/') + 1;
  const isRead = !reviewed && read;
  const folds = disclosed !== undefined;
  const showMark = folds || reserveReviewMark || reviewed || read;
  const status = whole ? STATUS_MARKS[file.status] : undefined;
  const counts =
    whole && file.additions !== null ? `+${file.additions} −${file.deletions ?? 0}` : undefined;
  return (
    <Button
      {...rest}
      variant="ghost"
      active={selected && !folds}
      aria-current={selected && !folds ? 'true' : undefined}
      aria-expanded={disclosed}
      title={file.path}
      onClick={() => onChoose?.(file.path)}
      size="row"
      className={cn('@container/file w-full px-0', className)}
    >
      <span
        aria-hidden
        className={cn(
          'grid min-w-0 flex-1 items-center gap-x-1.5 gap-y-0.5 px-2 @min-[19rem]/file:grid-flow-col',
          showMark ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)_auto]',
          showMark && offscreen && 'before:size-3.5',
        )}
      >
        {showMark && !offscreen ? (
          <span
            className="grid size-3.5 shrink-0 place-items-center"
            title={reviewed ? t('reviewedFile') : isRead ? t('readElsewhere') : undefined}
          >
            {folds ? (
              <ChevronRight
                className={cn(
                  'text-muted-foreground transition-transform motion-reduce:transition-none',
                  disclosed && 'rotate-90',
                )}
              />
            ) : reviewed ? (
              <Check className="text-success" />
            ) : isRead ? (
              <Eye className="text-muted-foreground" />
            ) : null}
          </span>
        ) : null}
        <span className="min-w-0 truncate font-mono text-foreground">
          {offscreen ? file.path : file.path.slice(cut)}
          {cut > 0 && !offscreen ? (
            <span className="text-muted-foreground"> {file.path.slice(0, cut - 1)}</span>
          ) : null}
        </span>
        {file.provenance && file.provenance !== 'managed_agent' && !unmarked ? (
          <span
            className={cn(
              'flex @max-[19rem]/file:order-last @max-[19rem]/file:col-span-2',
              showMark ? '@max-[19rem]/file:col-start-2' : '@max-[19rem]/file:col-start-1',
            )}
          >
            <ChangeOriginMark provenance={file.provenance} commandWindow={file.commandWindow} />
          </span>
        ) : null}
        {!offscreen ? (
          <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
            {status ? (
              <span className={status.tone} title={t(`status.${file.status}`)}>
                {status.letter}
              </span>
            ) : null}
            {file.binary ? <span className="text-muted-foreground">bin</span> : null}
            {whole && file.additions !== null ? (
              <>
                {file.additions > 0 || !file.deletions ? (
                  <span className="text-success">+{file.additions}</span>
                ) : null}
                {file.deletions ? (
                  <span className="text-destructive">−{file.deletions}</span>
                ) : null}
              </>
            ) : null}
          </span>
        ) : null}
      </span>
      <span className="sr-only">
        {[
          file.path,
          whole ? t(`status.${file.status}`) : undefined,
          counts,
          file.binary ? 'bin' : undefined,
          file.commandWindow && file.provenance === 'mixed'
            ? t('provenance.commandWindow')
            : file.provenance
              ? t(`provenance.${file.provenance}`)
              : undefined,
          reviewed ? t('reviewedFile') : isRead ? t('readElsewhere') : undefined,
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </Button>
  );
}

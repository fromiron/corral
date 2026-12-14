import type { BundleChange } from '@corral/contracts';
import { useTranslations } from 'use-intl';
import { Check, Eye } from '../icons.ts';
import { useSize } from '../lib/size-context.tsx';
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
    <Badge size="compact" title={t(`provenance.${key}`)}>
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
  unmarked = false,
  onChoose,
  className,
  ...rest
}: {
  file: ChangedFile;
  whole?: boolean;
  selected?: boolean;
  reviewed?: boolean;
  read?: boolean;
  unmarked?: boolean;
  onChoose?: (path: string) => void;
} & Omit<ButtonProps, 'children' | 'onClick' | 'variant' | 'title'>) {
  const t = useTranslations('Files');
  const compact = useSize().variant === 'compact';
  const cut = file.path.lastIndexOf('/') + 1;
  const isRead = !reviewed && read;
  const status = whole ? STATUS_MARKS[file.status] : undefined;
  const counts =
    whole && file.additions !== null ? `+${file.additions} −${file.deletions ?? 0}` : undefined;
  return (
    <Button
      {...rest}
      variant={selected ? 'secondary' : 'ghost'}
      aria-current={selected ? 'true' : undefined}
      title={file.path}
      onClick={() => onChoose?.(file.path)}
      className={cn(
        'h-auto w-full justify-start whitespace-normal px-2 py-1 text-left',
        compact ? 'min-h-7' : 'min-h-9',
        className,
      )}
    >
      <span
        aria-hidden
        className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-0.5"
      >
        <span
          className="grid size-3.5 shrink-0 place-items-center"
          title={reviewed ? t('reviewedFile') : isRead ? t('readElsewhere') : undefined}
        >
          {reviewed ? (
            <Check className="text-success" />
          ) : isRead ? (
            <Eye className="text-muted-foreground" />
          ) : null}
        </span>
        <span className="min-w-0 truncate font-mono">
          {file.path.slice(cut)}
          {cut > 0 ? (
            <span className="text-muted-foreground"> {file.path.slice(0, cut - 1)}</span>
          ) : null}
        </span>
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
              {file.deletions ? <span className="text-destructive">−{file.deletions}</span> : null}
            </>
          ) : null}
        </span>
        {file.provenance && file.provenance !== 'managed_agent' && !unmarked ? (
          <span className="col-start-2 flex">
            <ChangeOriginMark provenance={file.provenance} commandWindow={file.commandWindow} />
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

import { Button, Dialog, DialogContent, DialogTitle } from '@corral/react/components';
import { useRef } from 'react';
import { useTranslations } from 'use-intl';
import { shortHash } from './automation.ts';
export type PushAsk = { remote: string; branch: string; count: number | null; head: string | null };

export function PushDefaultDialog({
  value,
  scope,
  onKeep,
  onConfirm,
}: {
  value: PushAsk | null;
  scope: 'conversation' | 'attempt';
  onKeep(): void;
  onConfirm(value: PushAsk): void;
}) {
  const t = useTranslations('Git');
  const keep = useRef<HTMLButtonElement>(null);
  const last = useRef(value);
  if (value) last.current = value;
  const shown = last.current;
  const to = shown ? `${shown.remote}/${shown.branch}` : '';
  return (
    <Dialog open={value !== null} onOpenChange={(open) => !open && onKeep()}>
      <DialogContent
        initialFocus={keep}
        showCloseButton={false}
        className="flex flex-col gap-4 p-6"
      >
        <DialogTitle>{shown ? t('pushDefault.title', { to }) : null}</DialogTitle>
        {shown ? (
          <div className="flex flex-col gap-2">
            <code
              className="block rounded-lg bg-muted px-3 py-2 font-mono text-caption break-all"
              title={shown.head ?? undefined}
            >
              {`${to} `}
              <span className="inline-block whitespace-nowrap">{`← ${shortHash(shown.head)}`}</span>
            </code>
            <p className="text-body">
              {shown.count === null
                ? t('pushDefault.unknown')
                : t('pushDefault.count', { count: shown.count })}
            </p>
            <p className="text-caption text-muted-foreground">{t(`pushDefault.${scope}`)}</p>
          </div>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button ref={keep} variant="secondary" onClick={onKeep}>
            {t('pushDefault.keep')}
          </Button>
          <Button tone="warning" onClick={() => value && onConfirm(value)}>
            {t('push')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

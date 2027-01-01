import type { Scheduler } from '@corral/contracts';
import { sha256Hex } from '@corral/core';
import {
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Spinner,
  StatusBadge,
} from '@corral/react/components';
import { X } from '@corral/react/icons';
import { useRef, useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { BriefComparison, briefFocus } from '../workbench/BriefComparison.tsx';
import { standingIcon, useStandingLabel } from '../workbench/briefStanding.ts';
import { touchTarget } from '../workbench/CheckPreparation.tsx';
import { demoBrief, redirectExample } from './brief.ts';
import { loginBug, loginFix } from './examples.ts';

type Step = 'initial' | 'stale' | 'checking' | 'checked';

const afterDelay: Scheduler['after'] = (ms, done) => {
  const timer = window.setTimeout(done, ms);
  return () => window.clearTimeout(timer);
};

export function DemoBrief({
  disabled,
  after = afterDelay,
}: {
  disabled: boolean;
  after?: Scheduler['after'];
}) {
  const t = useTranslations();
  const [step, setStep] = useState<Step>('initial');
  const close = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const cancel = useRef<(() => void) | null>(null);
  const checking = step === 'checking';
  const stale = step === 'stale' || checking;
  const version = step === 'initial' ? 'v1' : 'v2';
  const checkedVersion = step === 'checked' ? 'v2' : 'v1';
  const check = t('Demo.check');
  const brief = demoBrief({
    locale: useLocale(),
    sessionId: 'demo_logout',
    baseTree: sha256Hex(loginBug),
    headTree: sha256Hex(step === 'initial' ? loginFix.text : redirectExample),
    login: step === 'initial' ? 'fix' : 'redirect',
  });
  const standing = stale ? 'stale' : 'pass';
  const CheckIcon = standingIcon(standing);
  const result = useStandingLabel({ state: standing, names: stale ? [] : [check] });
  const advance = () => {
    if (body.current && (step === 'initial' || step === 'checked')) body.current.scrollTop = 0;
    if (step === 'initial') setStep('stale');
    else if (step === 'checked') setStep('initial');
    else if (step === 'stale' && !cancel.current) {
      setStep('checking');
      cancel.current = after(750, () => {
        cancel.current = null;
        setStep('checked');
      });
    }
  };
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) setStep('initial');
        else {
          cancel.current?.();
          cancel.current = null;
        }
      }}
    >
      <DialogTrigger
        render={
          <Button variant="primary" className={touchTarget} disabled={disabled}>
            {t('Demo.finished')}
          </Button>
        }
      />
      <DialogContent
        size="xl"
        initialFocus={close}
        showCloseButton={false}
        className="@container/demo group/demo flex max-h-[min(calc(100dvh-1rem),58rem)] min-w-0 flex-col gap-0 overflow-hidden p-0 max-sm:w-[calc(100%-1rem)]"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-10 hidden bg-black/40 dark:bg-black/80 group-data-[nested-dialog-open]/demo:block"
        />
        <DialogHeader className="mb-0 shrink-0 flex-row items-center justify-between gap-2 border-b border-border px-3 py-1 sm:px-6 sm:py-2">
          <DialogTitle className="m-0 flex min-w-0 flex-wrap items-center gap-2">
            {t('ProofBrief.tab')}
            <StatusBadge status="simulated" label={t('Shell.stateSimulated')} />
          </DialogTitle>
          <DialogClose
            render={
              <Button
                ref={close}
                variant="ghost"
                size="icon"
                className={touchTarget}
                aria-label={t('Common.close')}
              >
                <X aria-hidden />
              </Button>
            }
          />
        </DialogHeader>
        <DialogDescription className="sr-only">{t('Demo.request')}</DialogDescription>
        <div
          ref={body}
          className="isolate flex min-h-0 flex-col gap-4 overflow-y-auto p-3 sm:px-6 sm:py-4"
          data-testid="demo-brief-body"
        >
          <BriefComparison
            key={version}
            brief={brief}
            focus={briefFocus(brief, brief.details.presentation)}
            presentation={brief.details.presentation}
          />
          <details
            aria-label={t('Demo.log')}
            className="border-t border-border-subtle text-caption"
          >
            <summary className="cursor-pointer py-3 tabular-nums text-muted-foreground">
              {t('Demo.log')} · {t('Shell.stateSimulated')} · {checkedVersion}
            </summary>
            <dl className="m-0 grid gap-3 @min-[26rem]/demo:grid-cols-2">
              <div>
                <dt>
                  <StatusBadge status="failed" label={t('Demo.before')} />
                </dt>
                <dd className="m-0 mt-1">{t('Demo.beforeLog')}</dd>
              </div>
              <div>
                <dt>
                  <StatusBadge status="completed" label={t('Demo.after')} />
                </dt>
                <dd className="m-0 mt-1">{t('Demo.afterLog')}</dd>
              </div>
            </dl>
          </details>
        </div>
        <div className="flex shrink-0 flex-col gap-1 border-t border-border bg-background px-3 py-2 @min-[30rem]/demo:flex-row @min-[30rem]/demo:items-center @min-[30rem]/demo:justify-between sm:gap-2 sm:px-6 sm:py-3">
          <div
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-caption"
          >
            <span
              className={cn(
                'inline-flex items-center gap-1',
                !checking && (stale ? 'text-warning' : 'text-success'),
              )}
            >
              {checking ? <Spinner /> : <CheckIcon aria-hidden className="size-3.5 shrink-0" />}
              {checking
                ? t('CheckQueue.running')
                : stale
                  ? t('Demo.earlier', { checked: checkedVersion, current: version })
                  : result}
            </span>
            {!stale ? (
              <span className="text-muted-foreground">{t('Demo.current', { version })}</span>
            ) : null}
          </div>
          <Button
            aria-disabled={checking || undefined}
            aria-busy={checking || undefined}
            onClick={advance}
            className={cn(
              'h-auto min-h-9 whitespace-normal py-2 forced-colors:text-[ButtonText]',
              touchTarget,
            )}
          >
            {step === 'initial' ? t('Demo.change') : stale ? t('Demo.recheck') : t('Demo.reset')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

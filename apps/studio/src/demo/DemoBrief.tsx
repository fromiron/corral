import type { Scheduler } from '@corral/contracts';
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
  fontWeights,
  Provenance,
  Spinner,
  StatusBadge,
  Tooltip,
} from '@corral/react/components';
import { CircleDashed, X } from '@corral/react/icons';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { standingIcon, useStandingLabel } from '../workbench/briefStanding.ts';
import { touchTarget } from '../workbench/CheckPreparation.tsx';
import { loginFix } from './examples.ts';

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
  const action = useRef<HTMLButtonElement>(null);
  const cancel = useRef<(() => void) | null>(null);
  const checking = step === 'checking';
  const stale = step === 'stale' || checking;
  const version = step === 'initial' ? 'v1' : 'v2';
  const checkedVersion = step === 'checked' ? 'v2' : 'v1';
  const check = t('Demo.check');
  const standing = stale ? 'stale' : 'pass';
  const CheckIcon = standingIcon(standing);
  const result = useStandingLabel({ state: standing, names: stale ? [] : [check] });
  const advance = () => {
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
          <Button variant="secondary" className={touchTarget} disabled={disabled}>
            {t('Demo.finished')}
          </Button>
        }
      />
      <DialogContent
        size="lg"
        position="top"
        initialFocus={action}
        showCloseButton={false}
        className="flex max-h-[82dvh] origin-top flex-col gap-3 overflow-hidden p-4 sm:p-6"
      >
        <DialogHeader className="mb-0 shrink-0 flex-row items-center justify-between gap-2">
          <DialogTitle className="m-0 flex min-w-0 flex-wrap items-center gap-2">
            {t('ProofBrief.tab')}
            <StatusBadge status="simulated" label={t('Shell.stateSimulated')} />
          </DialogTitle>
          <DialogClose
            render={
              <Button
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
        <div className="@container/demo flex min-h-0 flex-col gap-3">
          <div
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-caption"
          >
            <span
              className={cn(
                'inline-flex items-center gap-1 @max-[26rem]/demo:basis-full',
                !checking && (stale ? 'text-warning' : 'text-success'),
              )}
            >
              {checking ? <Spinner /> : <CheckIcon aria-hidden className="size-3.5 shrink-0" />}
              {checking ? t('CheckQueue.running') : result}
            </span>
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <CircleDashed aria-hidden className="size-3.5 shrink-0" />
              {t('Criteria.notReviewed')}
            </span>
            {stale ? (
              <Provenance
                provenance={{ kind: 'stale', recordedTree: checkedVersion, currentTree: version }}
              />
            ) : (
              <StatusBadge status="current" label={t('Demo.current', { version })} />
            )}
          </div>
          <section
            className="flex min-h-0 min-w-0 flex-col gap-3 overflow-y-auto fill-group p-3"
            aria-label={t('ProofBrief.checks.title')}
          >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3
                className="m-0 text-subtitle"
                style={{ fontVariationSettings: fontWeights.semibold }}
              >
                {t('ProofBrief.checks.title')}
              </h3>
              <DialogDescription className="m-0">{check}</DialogDescription>
            </div>
            <div className="grid items-center gap-2 @min-[26rem]/demo:grid-cols-2">
              <div className="flex flex-wrap items-center gap-2 text-caption">
                <Tooltip content={loginFix.path}>
                  <code className="wrap-anywhere">{loginFix.path}</code>
                </Tooltip>
                <span className="tabular-nums text-muted-foreground">{version}</span>
              </div>
              <Button
                ref={action}
                aria-disabled={checking || undefined}
                aria-busy={checking || undefined}
                onClick={advance}
                className={cn(
                  'h-auto min-h-9 whitespace-normal py-2 forced-colors:text-[ButtonText]',
                  touchTarget,
                )}
              >
                {step === 'initial'
                  ? t('Demo.change')
                  : stale
                    ? t('Demo.recheck')
                    : t('Demo.reset')}
              </Button>
            </div>
            <section aria-label={t('Demo.log')} className="flex flex-col gap-2 text-caption">
              <div className="tabular-nums text-muted-foreground">
                {t('Demo.log')} · {t('Shell.stateSimulated')} · {checkedVersion}
              </div>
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
            </section>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}

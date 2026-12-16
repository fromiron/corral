import type { RunSessionStore } from '@corral/react';
import { Button, fontWeights, Switch } from '@corral/react/components';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../services.tsx';
import { type GuideStepState, guideSteps } from './guide.ts';

const MARK: Record<GuideStepState, string> = {
  done: '✓',
  current: '→',
  pending: '○',
  missed: '–',
};

const TONE: Record<GuideStepState, string> = {
  done: 'text-success',
  current: 'text-foreground',
  pending: 'text-muted-foreground',
  missed: 'text-muted-foreground line-through decoration-muted/60',
};

/** The current step reads as the emphasized one. */
const weight = (state: GuideStepState) =>
  state === 'current' ? { fontVariationSettings: fontWeights.semibold } : undefined;

/**
 * What to look for in the demo team's run. Steps follow the committed projection of
 * the run of this Corral; a run of another Corral in the same session does not count.
 */
export function DemoGuide({
  session,
  corralId,
  onSteer,
}: {
  session: RunSessionStore;
  corralId: string;
  onSteer: (executionId: string) => void;
}) {
  const t = useTranslations('Demo.guide');
  const editor = useTranslations('TeamEditor');
  const projection = useStore(session, (s) =>
    s.definition?.id === corralId ? s.projection : null,
  );
  const steps = useMemo(() => guideSteps(projection), [projection]);
  const target = steps.find((s) => s.id === 'steer')?.steerTarget ?? null;
  const { armGuidePause } = useServices();
  // Opt-in: the demo worker pauses the run through the normal run command at the round 2
  // Writer's first request (demo/guide-pause.ts); here the instruction box turns to that Writer.
  const [armed, setArmed] = useState(false);
  const pausedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!armed || !target || pausedFor.current === target) return;
    pausedFor.current = target;
    setArmed(false);
    onSteer(target);
  }, [armed, target, onSteer]);
  return (
    <section aria-labelledby="demo-guide-heading" className="fill-group p-3 text-caption">
      <details open>
        <summary className="cursor-pointer">
          <h2
            id="demo-guide-heading"
            className="inline text-subtitle"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {t('heading')}
          </h2>
        </summary>
        <p className="mt-1 text-muted-foreground">{t('intro')}</p>
        <ol className="mt-2 flex flex-col gap-1.5">
          {steps.map((step) => (
            <li
              key={step.id}
              data-step={step.id}
              data-state={step.state}
              aria-current={step.state === 'current' ? 'step' : undefined}
              className="flex gap-2"
            >
              <span
                aria-hidden="true"
                className={`w-3 shrink-0 ${TONE[step.state]}`}
                style={weight(step.state)}
              >
                {MARK[step.state]}
              </span>
              <span className="flex flex-col gap-1">
                <span className={TONE[step.state]} style={weight(step.state)}>
                  {t(`steps.${step.id}`, { mockTest: editor('mockTest') })}
                </span>
                <span className="text-muted-foreground">{t(`state.${step.state}`)}</span>
                {step.id === 'steer' &&
                (step.state === 'pending' ||
                  (step.state === 'current' && pausedFor.current !== target)) ? (
                  <Switch
                    label={t('pauseAtRound2')}
                    size="compact"
                    checked={armed}
                    onToggle={() => {
                      setArmed(!armed);
                      armGuidePause?.(!armed);
                    }}
                  />
                ) : null}
                {step.steerTarget ? (
                  <Button
                    variant="tertiary"
                    size="compact"
                    type="button"
                    onClick={() => onSteer(step.steerTarget as string)}
                    className="self-start"
                  >
                    {t('steerAction')}
                  </Button>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}

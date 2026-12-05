import {
  hasReviewLoop,
  type PlanExecutionOptions,
  TEAM_PATTERNS,
  TEAM_SLOTS,
  type TeamPattern,
  type TeamSlot,
} from '@corral/contracts';
import type { PlanCompilerInput } from '@corral/core';
import {
  Badge,
  Banner,
  BannerTitle,
  Button,
  CheckboxGroup,
  CheckboxItem,
  cn,
  fontWeights,
  type ModelOption,
  ModelSelect,
  PreviewCard,
  PreviewCardGrid,
  PreviewCardGroup,
  RadioGroup,
  RadioItem,
  SectionLabel,
  Select,
  Switch,
  Textarea,
  useShape,
} from '@corral/react/components';
import { ArrowDown, Repeat2 } from '@corral/react/icons';
import { Fragment, type ReactNode, useId, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  CRITERIA_MAX,
  CRITERION_MAX,
  compilePlan,
  controlOf,
  criterionText,
  includedSlots,
  initialPlanOptions,
  type PlanCompiled,
  type PlanControl,
  type PlanSource,
  selectedIds,
  withCriterionChosen,
  withCriterionText,
  withPattern,
  withSlots,
} from './planOptions.ts';

export interface PlanState {
  options: PlanExecutionOptions;
  compiled: PlanCompiled | null;
  launchable: boolean;
}

type Translate = ReturnType<typeof useTranslations<'PlanPanel'>>;
const ROUNDS = [1, 2, 3] as const;
const SLOT_IDS = new Set<string>(Object.values(TEAM_SLOTS).flat());
const semibold = { fontVariationSettings: fontWeights.semibold };

function PatternShape({ pattern }: { pattern: TeamPattern }) {
  const t = useTranslations('PlanPanel');
  const shape = useShape();
  const loop = hasReviewLoop(pattern);
  return (
    <div
      aria-hidden
      className="flex h-full flex-col items-center justify-center gap-0.5 p-2 text-micro text-muted-foreground"
    >
      {TEAM_SLOTS[pattern].map((slot, index) => (
        <Fragment key={slot}>
          {index ? (
            loop && slot === 'reviewer' ? (
              <Repeat2 className="size-3" />
            ) : (
              <ArrowDown className="size-3" />
            )
          ) : null}
          <span
            className={cn('max-w-full truncate border border-border bg-card px-1.5', shape.item)}
          >
            {t(`slots.${slot}`)}
          </span>
        </Fragment>
      ))}
    </div>
  );
}

function conflictText(t: Translate, reason: string) {
  const key = `conflict.${reason}` as const;
  return t.has(key) ? t(key) : t('conflict.other');
}

function Section({
  control,
  label,
  toggle,
  suggested,
  conflict,
  onUndo,
  children,
}: {
  control: PlanControl;
  label?: string;
  toggle?: ReactNode;
  suggested: boolean;
  conflict: string | null;
  onUndo?: (() => void) | undefined;
  children?: ReactNode;
}) {
  const t = useTranslations('PlanPanel');
  const labelId = useId();
  const messageId = useId();
  return (
    <fieldset
      data-plan-control={control}
      aria-labelledby={label ? labelId : undefined}
      aria-describedby={conflict ? messageId : undefined}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <div id={label ? labelId : undefined} className="flex min-h-6 min-w-0 items-center gap-2">
        {label ? <SectionLabel>{label}</SectionLabel> : toggle}
        {suggested ? <Badge color="blue">{t('suggested')}</Badge> : null}
      </div>
      {children}
      {conflict ? (
        <div className="flex flex-wrap items-center gap-x-2 text-caption">
          <p id={messageId} className="text-warning">
            {conflict}
          </p>
          {onUndo ? (
            <Button variant="tertiary" onClick={onUndo}>
              {t('undo')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}

export function PlanOptionsPanel({
  source,
  suggested,
  initial,
  models,
  scenarios = [],
  savedDefinition,
  permission,
  disabled = false,
  titled = false,
  children,
}: {
  source: PlanSource;
  suggested?: Partial<PlanExecutionOptions> | undefined;
  initial?: PlanExecutionOptions | undefined;
  models: readonly ModelOption[];
  scenarios?: readonly { id: string; name: string }[];
  savedDefinition?: PlanCompilerInput['savedDefinition'];
  permission?: ReactNode;
  disabled?: boolean;
  titled?: boolean;
  children?: (plan: PlanState) => ReactNode;
}) {
  const t = useTranslations('PlanPanel');
  const [options, setOptions] = useState(
    () => initial ?? initialPlanOptions(source.criteria, suggested),
  );
  const [edited, setEdited] = useState<ReadonlySet<PlanControl>>(() => new Set());
  const [editing, setEditing] = useState<{ itemId: string; text: string } | null>(null);
  const scenarioIds = useMemo(() => scenarios.map((scenario) => scenario.id), [scenarios]);
  const result = useMemo(
    () =>
      compilePlan(source, options, {
        savedDefinition,
        registeredScenarioIds: scenarioIds,
      }),
    [source, options, savedDefinition, scenarioIds],
  );
  const [lastValid, setLastValid] = useState<{
    options: PlanExecutionOptions;
    compiled: PlanCompiled;
  } | null>(null);
  if (result.ok && lastValid?.options !== options) setLastValid({ options, compiled: result });
  const conflict = !result.ok && result.code === 'PLAN_CONFLICT' ? result : null;
  const limit = !result.ok && result.code === 'CRITERIA_LIMIT_EXCEEDED' ? result : null;
  const conflicted = conflict ? controlOf(conflict.field) : null;
  const shown = result.ok ? result : (lastValid?.compiled ?? null);
  const plan: PlanState = {
    options,
    compiled: shown,
    launchable: result.ok && !disabled,
  };
  const change = (control: PlanControl, next: PlanExecutionOptions) => {
    setOptions(next);
    if (!edited.has(control)) setEdited(new Set([...edited, control]));
  };
  const undo =
    lastValid && conflict
      ? () => {
          setOptions(lastValid.options);
          setEditing(null);
        }
      : undefined;
  const isSuggested = (control: PlanControl) =>
    Boolean(suggested && control in suggested && !edited.has(control));
  const section = (control: PlanControl) => ({
    control,
    suggested: isSuggested(control),
    conflict: conflicted === control && conflict ? conflictText(t, conflict.reason) : null,
    onUndo: conflicted === control ? undo : undefined,
  });
  const locked = (control: PlanControl) => disabled || conflicted === control;
  const slots = TEAM_SLOTS[options.pattern];
  const included = includedSlots(options);
  const slotName = (slot: TeamSlot) => t(`slots.${slot}`);
  const modelChoices = [{ id: '', name: t('defaultModel'), description: '' }, ...models];
  const chosenIds = selectedIds(source.criteria, options);
  const chosenCount = chosenIds.length;
  const offending = new Set(
    limit?.offendingIndices.map((index) => chosenIds[index]).filter(Boolean) ?? [],
  );
  const leftOut = source.criteria.filter((criterion) => !chosenIds.includes(criterion.itemId));
  const summary = shown
    ? t('summary', {
        steps: shown.draft.definition.roles
          .map((role) => (SLOT_IDS.has(role.id) ? slotName(role.id as TeamSlot) : role.name))
          .join(' → '),
        count: shown.selectedCriteria.length,
      })
    : null;
  return (
    <section aria-label={t('heading')} className="flex min-w-0 flex-col gap-4 text-body">
      <div data-plan-header className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2">
          {titled ? (
            <h3 className="text-subtitle" style={semibold}>
              {t('heading')}
            </h3>
          ) : null}
          {conflict && lastValid ? (
            <span role="status" className="text-caption text-warning">
              {t('lastValid')}
            </span>
          ) : null}
        </div>
        {summary ? (
          <p data-plan-summary className="text-caption text-muted-foreground wrap-anywhere">
            {summary}
          </p>
        ) : null}
      </div>
      <fieldset
        data-plan-suggestable
        aria-label={t('options')}
        className="flex min-w-0 flex-col gap-4"
      >
        <Section {...section('pattern')} label={t('pattern')}>
          <PreviewCardGroup
            value={options.pattern}
            values={TEAM_PATTERNS}
            onValueChange={(pattern) => {
              if (locked('pattern') || pattern === options.pattern) return;
              change('pattern', withPattern(options, pattern as TeamPattern));
            }}
            aria-label={t('pattern')}
            className="-mx-1"
          >
            <PreviewCardGrid>
              {TEAM_PATTERNS.map((pattern, index) => (
                <PreviewCard
                  key={pattern}
                  index={index}
                  value={pattern}
                  label={t(`patterns.${pattern}`)}
                  preview={<PatternShape pattern={pattern} />}
                />
              ))}
            </PreviewCardGrid>
          </PreviewCardGroup>
        </Section>
        {slots.length > 1 ? (
          <Section {...section('includedSlots')} label={t('steps')}>
            <CheckboxGroup
              checkedIndices={
                new Set(slots.flatMap((slot, index) => (included.includes(slot) ? [index] : [])))
              }
            >
              {slots.map((slot, index) => (
                <CheckboxItem
                  key={slot}
                  index={index}
                  label={slotName(slot)}
                  checked={included.includes(slot)}
                  disabled={locked('includedSlots')}
                  onToggle={() =>
                    change(
                      'includedSlots',
                      withSlots(
                        options,
                        included.includes(slot)
                          ? included.filter((item) => item !== slot)
                          : [...included, slot],
                      ),
                    )
                  }
                />
              ))}
            </CheckboxGroup>
          </Section>
        ) : null}
        <Section {...section('slotModels')} label={t('models')}>
          <div className="flex min-w-0 flex-col gap-2">
            {included.map((slot) => (
              <ModelSelect
                key={slot}
                label={t('slotModel', { slot: slotName(slot) })}
                value={options.slotModels?.[slot] ?? ''}
                options={modelChoices}
                disabled={locked('slotModels')}
                onValueChange={(profile) => {
                  const { [slot]: _old, ...others } = options.slotModels ?? {};
                  const slotModels = profile ? { ...others, [slot]: profile } : others;
                  const { slotModels: _models, ...rest } = options;
                  change(
                    'slotModels',
                    Object.keys(slotModels).length ? { ...rest, slotModels } : rest,
                  );
                }}
              />
            ))}
          </div>
        </Section>
        {hasReviewLoop(options.pattern) || options.reviewRounds !== undefined ? (
          <Section {...section('reviewRounds')} label={t('reviewRounds')}>
            <RadioGroup
              value={options.reviewRounds ? String(options.reviewRounds) : ''}
              aria-label={t('reviewRounds')}
              aria-disabled={locked('reviewRounds') || undefined}
              onValueChange={(value) => {
                if (locked('reviewRounds')) return;
                change('reviewRounds', {
                  ...options,
                  reviewRounds: Number(value) as 1 | 2 | 3,
                });
              }}
            >
              {ROUNDS.map((count, index) => (
                <RadioItem
                  key={count}
                  index={index}
                  value={String(count)}
                  label={t('rounds', { count })}
                  {...(locked('reviewRounds')
                    ? {
                        'aria-disabled': true,
                        tabIndex: -1,
                        className: 'cursor-not-allowed opacity-50',
                      }
                    : {})}
                />
              ))}
            </RadioGroup>
          </Section>
        ) : null}
        <Section
          {...section('finalApproval')}
          toggle={
            <Switch
              label={t('finalApproval')}
              checked={options.finalApproval}
              disabled={locked('finalApproval')}
              onToggle={() =>
                change('finalApproval', { ...options, finalApproval: !options.finalApproval })
              }
            />
          }
        />
        <Section {...section('breakpoints')} label={t('breakpoints')}>
          <CheckboxGroup
            checkedIndices={
              new Set(
                included.flatMap((slot, index) =>
                  options.breakpoints?.includes(slot) ? [index] : [],
                ),
              )
            }
          >
            {included.map((slot, index) => (
              <CheckboxItem
                key={slot}
                index={index}
                label={t('breakBefore', { slot: slotName(slot) })}
                checked={Boolean(options.breakpoints?.includes(slot))}
                disabled={locked('breakpoints')}
                onToggle={() => {
                  const current = options.breakpoints ?? [];
                  const breakpoints = current.includes(slot)
                    ? current.filter((id) => id !== slot)
                    : [...current, slot];
                  const { breakpoints: _old, ...rest } = options;
                  change('breakpoints', breakpoints.length ? { ...rest, breakpoints } : rest);
                }}
              />
            ))}
          </CheckboxGroup>
        </Section>
        <Section
          {...section('outrider')}
          toggle={
            <Switch
              label={t('outriderOn')}
              checked={Boolean(options.outrider?.enabled)}
              disabled={locked('outrider') || (!options.outrider && !models.length)}
              onToggle={() => {
                const { outrider, ...rest } = options;
                change(
                  'outrider',
                  outrider?.enabled
                    ? rest
                    : {
                        ...rest,
                        outrider: {
                          enabled: true,
                          modelProfile: outrider?.modelProfile ?? models[0]?.id ?? '',
                          mode: outrider?.mode ?? 'consultation',
                        },
                      },
                );
              }}
            />
          }
        >
          {options.outrider?.enabled ? (
            <ModelSelect
              label={t('outriderModel')}
              value={options.outrider.modelProfile}
              options={[...models]}
              disabled={locked('outrider')}
              onValueChange={(modelProfile) =>
                options.outrider &&
                change('outrider', { ...options, outrider: { ...options.outrider, modelProfile } })
              }
            />
          ) : null}
        </Section>
        {scenarios.length || options.proofScenarioId ? (
          <Section
            {...section('proofScenarioId')}
            toggle={
              <Switch
                label={t('proof')}
                checked={Boolean(options.proofScenarioId)}
                disabled={
                  locked('proofScenarioId') || (!options.proofScenarioId && !scenarios.length)
                }
                onToggle={() => {
                  const { proofScenarioId, ...rest } = options;
                  const first = scenarios[0]?.id;
                  change(
                    'proofScenarioId',
                    proofScenarioId || !first ? rest : { ...rest, proofScenarioId: first },
                  );
                }}
              />
            }
          >
            {options.proofScenarioId && scenarios.length > 1 ? (
              <Select
                label={t('proofScenario')}
                value={options.proofScenarioId}
                disabled={locked('proofScenarioId')}
                onValueChange={(proofScenarioId) =>
                  change('proofScenarioId', { ...options, proofScenarioId })
                }
                options={scenarios.map((scenario) => ({
                  value: scenario.id,
                  label: scenario.name,
                }))}
              />
            ) : null}
          </Section>
        ) : null}
      </fieldset>
      <Section {...section('criteria')} suggested={false} onUndo={undefined} label={t('criteria')}>
        {source.criteria.length > CRITERIA_MAX ? (
          <Banner status="warning">
            <BannerTitle>{t('limit', { count: source.criteria.length })}</BannerTitle>
          </Banner>
        ) : null}
        {source.criteria.length ? (
          <p aria-live="polite" className="text-caption text-muted-foreground tabular-nums">
            {t('chosen', { count: chosenCount })}
          </p>
        ) : (
          <p className="text-caption text-muted-foreground">{t('noCriteria')}</p>
        )}
        <CheckboxGroup
          checkedIndices={
            new Set(
              source.criteria.flatMap((criterion, index) =>
                chosenIds.includes(criterion.itemId) ? [index] : [],
              ),
            )
          }
        >
          {source.criteria.map((criterion, index) => {
            const chosen = chosenIds.includes(criterion.itemId);
            const text = criterionText(criterion, options);
            return (
              <CheckboxItem
                key={criterion.itemId}
                index={index}
                label={text}
                checked={chosen}
                disabled={disabled || (!chosen && chosenCount >= CRITERIA_MAX)}
                className="h-auto items-start py-2.5 wrap-anywhere"
                onToggle={() =>
                  change(
                    'criteria',
                    withCriterionChosen(source.criteria, options, criterion.itemId, !chosen),
                  )
                }
              />
            );
          })}
        </CheckboxGroup>
        {source.criteria.map((criterion) => {
          const text = criterionText(criterion, options);
          const tooLong = text.length > CRITERION_MAX || offending.has(criterion.itemId);
          if (editing?.itemId === criterion.itemId)
            return (
              <form
                key={criterion.itemId}
                className="flex flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const next = editing.text.trim();
                  if (next)
                    change(
                      'criteria',
                      withCriterionText(source.criteria, options, criterion.itemId, next),
                    );
                  setEditing(null);
                }}
              >
                <Textarea
                  aria-label={t('editLine')}
                  rows={3}
                  value={editing.text}
                  onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                />
                <p className="text-caption text-muted-foreground tabular-nums">
                  {editing.text.trim().length}/{CRITERION_MAX}
                </p>
                <div className="flex gap-2">
                  <Button type="submit" variant="secondary" disabled={!editing.text.trim()}>
                    {t('save')}
                  </Button>
                  <Button type="button" variant="tertiary" onClick={() => setEditing(null)}>
                    {t('cancel')}
                  </Button>
                </div>
              </form>
            );
          return tooLong ? (
            <div
              key={criterion.itemId}
              data-plan-too-long={criterion.itemId}
              className="flex min-w-0 flex-wrap items-center gap-x-2 text-caption"
            >
              <p className="min-w-0 truncate text-warning">
                {t('tooLong', { length: text.length })}
              </p>
              <span className="min-w-0 flex-1 truncate text-muted-foreground" title={text}>
                {text}
              </span>
              <Button
                variant="tertiary"
                disabled={disabled}
                onClick={() => setEditing({ itemId: criterion.itemId, text })}
              >
                {t('edit')}
              </Button>
            </div>
          ) : null;
        })}
        {leftOut.length > 0 && source.criteria.length > 1 ? (
          <details data-plan-left-out className="text-caption">
            <summary className="cursor-pointer text-muted-foreground">
              {t('leftOut', { count: leftOut.length })}
            </summary>
            <ul className="mt-1 flex list-outside list-disc flex-col gap-1 pl-5">
              {leftOut.map((criterion) => (
                <li key={criterion.itemId} className="wrap-anywhere">
                  {criterionText(criterion, options)}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </Section>
      {permission}
      {children?.(plan)}
    </section>
  );
}

import type { PlanCriterion, PlanExecutionOptions } from '@corral/contracts';
import {
  MEETING_CRITERIA_MAX as CRITERIA_MAX,
  MEETING_CRITERION_MAX as CRITERION_MAX,
  selectMeetingCriteria,
} from '@corral/core';
import {
  Banner,
  BannerTitle,
  Button,
  CheckboxGroup,
  CheckboxItem,
  Select,
  Switch,
  Textarea,
} from '@corral/react/components';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  criterionText,
  selectedIds,
  withCriterionChosen,
  withCriterionText,
} from './planOptions.ts';

export interface PlanState {
  options: PlanExecutionOptions;
  launchable: boolean;
}

export function PlanOptionsPanel({
  criteria,
  initial,
  scenarios = [],
  disabled = false,
  permission,
  children,
}: {
  criteria: readonly PlanCriterion[];
  initial?: PlanExecutionOptions | undefined;
  scenarios?: readonly { id: string; name: string }[];
  disabled?: boolean;
  permission?: ReactNode;
  children: (plan: PlanState) => ReactNode;
}) {
  const t = useTranslations('PlanPanel');
  const [options, setOptions] = useState<PlanExecutionOptions>(
    () => initial ?? (criteria.length > CRITERIA_MAX ? { selectedCriterionIds: [] } : {}),
  );
  const [editing, setEditing] = useState<PlanCriterion | null>(null);
  const result = selectMeetingCriteria({
    criteria: [...criteria],
    options,
    registeredScenarioIds: scenarios.map(({ id }) => id),
  });
  const conflict = !result.ok && result.code === 'PLAN_CONFLICT' ? result : null;
  const [previous, setPrevious] = useState<PlanExecutionOptions | null>(null);
  const change = (next: PlanExecutionOptions) => {
    if (result.ok) setPrevious(options);
    setOptions(next);
  };
  const chosenIds = selectedIds(criteria, options);
  const chosenCount = chosenIds.length;
  const leftOut = criteria.filter((c) => !chosenIds.includes(c.itemId));
  return (
    <>
      <section
        data-meeting-criteria
        aria-label={t('heading')}
        className="flex min-w-0 flex-col gap-2 text-body"
      >
        <h3 className="text-subtitle">{t('heading')}</h3>
        {scenarios.length || options.proofScenarioId ? (
          <Switch
            label={t('proof')}
            checked={Boolean(options.proofScenarioId)}
            disabled={disabled}
            onToggle={() => {
              const { proofScenarioId, ...rest } = options;
              const first = scenarios[0]?.id;
              change(proofScenarioId || !first ? rest : { ...rest, proofScenarioId: first });
            }}
          />
        ) : null}
        {options.proofScenarioId && scenarios.length ? (
          <Select
            label={t('proofScenario')}
            value={options.proofScenarioId}
            disabled={disabled}
            onValueChange={(proofScenarioId) => change({ ...options, proofScenarioId })}
            options={scenarios.map((s) => ({ value: s.id, label: s.name }))}
          />
        ) : null}
        {conflict ? (
          <div className="flex items-center gap-2 text-caption">
            <span role="alert" className="text-warning">
              {t.has(`conflict.${conflict.reason}`)
                ? t(`conflict.${conflict.reason}`)
                : t('conflict.other')}
            </span>
            {previous && !disabled ? (
              <Button
                variant="tertiary"
                onClick={() => {
                  setOptions(previous);
                  setEditing(null);
                }}
              >
                {t('undo')}
              </Button>
            ) : null}
          </div>
        ) : null}
        {criteria.length > CRITERIA_MAX ? (
          <Banner status="warning">
            <BannerTitle>{t('limit', { count: criteria.length })}</BannerTitle>
          </Banner>
        ) : null}
        {criteria.length ? (
          <p aria-live="polite" className="text-caption text-muted-foreground tabular-nums">
            {t('chosen', { count: chosenCount })}
          </p>
        ) : (
          <p className="text-caption text-muted-foreground">{t('noCriteria')}</p>
        )}
        <CheckboxGroup
          checkedIndices={
            new Set(
              criteria.flatMap((criterion, index) =>
                chosenIds.includes(criterion.itemId) ? [index] : [],
              ),
            )
          }
        >
          {criteria.map((criterion, index) => {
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
                  change(withCriterionChosen(criteria, options, criterion.itemId, !chosen))
                }
              />
            );
          })}
        </CheckboxGroup>
        {criteria.map((criterion) => {
          const text = criterionText(criterion, options);
          const tooLong = text.length > CRITERION_MAX;
          if (editing?.itemId === criterion.itemId)
            return (
              <form
                key={criterion.itemId}
                className="flex flex-col gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const next = editing.text.trim();
                  if (next) change(withCriterionText(criteria, options, criterion.itemId, next));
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
                  <Button
                    type="submit"
                    variant="secondary"
                    disabled={
                      disabled || !editing.text.trim() || editing.text.trim().length > CRITERION_MAX
                    }
                  >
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
                disabled={
                  disabled || (!chosenIds.includes(criterion.itemId) && chosenCount >= CRITERIA_MAX)
                }
                onClick={() => setEditing({ itemId: criterion.itemId, text })}
              >
                {t('edit')}
              </Button>
            </div>
          ) : null;
        })}
        {leftOut.length > 0 && criteria.length > 1 ? (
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
      </section>
      {permission}
      {children({ options, launchable: result.ok && !disabled && !editing })}
    </>
  );
}

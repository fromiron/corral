import type { HarnessApi } from '@corral/client';
import type { ModelChoice, PlaybookContent, RegisteredCheck } from '@corral/contracts';
import { effectiveContinuationLimit } from '@corral/core';
import { Button, Checkbox, fontWeights, Input, Select, Textarea } from '@corral/react/components';
import { type ReactNode, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useReading } from './reading.ts';
import type { ProfileInfo } from './useModels.ts';

export type PlaybookContext = {
  loadSkills?: HarnessApi['entries'] | undefined;
  profiles?: ProfileInfo[] | null;
  external?: boolean;
  hasGoal?: boolean;
  checks?: Pick<RegisteredCheck, 'id' | 'name'>[] | null;
};
const CURRENT = '@writer';
const DEFAULT = '@default';

export function PlaybookFields({
  children,
  context,
  content,
  disabled,
  reviewer,
  setContent,
  setReviewer,
}: {
  children?: ReactNode;
  context: PlaybookContext;
  content: PlaybookContent;
  disabled: boolean;
  reviewer: ModelChoice | undefined;
  setContent: (value: PlaybookContent) => void;
  setReviewer: (value: ModelChoice | undefined) => void;
}) {
  const t = useTranslations('Playbooks');
  const { profiles, external, checks, hasGoal } = context;
  const update = (patch: Partial<PlaybookContent>) => setContent({ ...content, ...patch });
  const count = effectiveContinuationLimit(hasGoal ? {} : undefined, content);
  const calls = content.independentReview || content.parallelInvestigation || count > 0 || hasGoal;
  const active = reviewer?.modelProfile;
  const listed = profiles?.find((p) => p.profileId === active);
  const missing = active ? profiles && !listed?.available : external;
  const toggleCheck = (id: string) =>
    update({
      checkIds: content.checkIds.includes(id)
        ? content.checkIds.filter((item) => item !== id)
        : [...content.checkIds, id],
    });
  return (
    <>
      <label className="grid gap-1">
        {t('instructions')}
        <Textarea
          rows={5}
          value={content.instructions}
          maxLength={20000}
          disabled={disabled}
          onChange={(event) => update({ instructions: event.currentTarget.value })}
        />
      </label>
      {children}
      <PlaybookSkills
        load={context.loadSkills}
        content={content}
        disabled={disabled}
        update={update}
      />
      <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0">
        <legend className="mb-1" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('conditions')}
        </legend>
        {checks?.map((check) => (
          <Checkbox
            key={check.id}
            label={check.name}
            checked={content.checkIds.includes(check.id)}
            onToggle={() => toggleCheck(check.id)}
            disabled={
              disabled || (!content.checkIds.includes(check.id) && content.checkIds.length >= 64)
            }
          />
        ))}
        {content.checkIds
          .filter((id) => !checks?.some((check) => check.id === id))
          .map((id) => (
            <Checkbox
              key={id}
              label={checks ? t('checkMissing', { id }) : id}
              checked
              onToggle={() => toggleCheck(id)}
              disabled={disabled}
            />
          ))}
        {checks === null ? (
          <p role="alert" className="text-caption text-destructive">
            {t('checksFailed')}
          </p>
        ) : null}
        {checks?.length === 0 && !content.checkIds.length ? (
          <p className="text-caption text-muted-foreground">{t('noChecks')}</p>
        ) : null}
        {content.checkIds.length ? (
          <p className="text-caption text-muted-foreground">{t('checkCopy')}</p>
        ) : null}
        <Checkbox
          label={t('review')}
          checked={content.independentReview}
          disabled={disabled}
          onToggle={() => update({ independentReview: !content.independentReview })}
        />
        {content.independentReview ? (
          <div className="grid min-w-0 gap-1 pb-1 pl-3">
            <span className="text-caption">{t('reviewer')}</span>
            <Select
              label={t('reviewer')}
              disabled={disabled}
              value={active ?? CURRENT}
              onValueChange={(value) =>
                setReviewer(value === CURRENT ? undefined : { modelProfile: value })
              }
              options={[
                { value: CURRENT, label: external ? t('selectReviewer') : t('sameWriter') },
                ...(active && !listed ? [{ value: active, label: active }] : []),
                ...(profiles ?? []).map((profile) => ({
                  value: profile.profileId,
                  label: profile.label,
                })),
              ]}
            />
            <p
              className={
                missing ? 'text-caption text-destructive' : 'text-caption text-muted-foreground'
              }
            >
              {t(missing ? 'reviewUnavailable' : 'reviewHint')}
            </p>
          </div>
        ) : null}
        <Checkbox
          label={t('approval')}
          checked={content.userApproval}
          disabled={disabled}
          onToggle={() => update({ userApproval: !content.userApproval })}
        />
        {content.userApproval ? (
          <p className="pl-3 text-caption text-muted-foreground">{t('approvalHint')}</p>
        ) : null}
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{t('continuations')}</span>
        <Select
          label={t('continuations')}
          value={String(content.maxContinuations ?? DEFAULT)}
          disabled={disabled}
          onValueChange={(value) => {
            const next = { ...content };
            if (value === DEFAULT) delete next.maxContinuations;
            else next.maxContinuations = Number(value);
            setContent(next);
          }}
          options={[
            {
              value: DEFAULT,
              label: t('automatic', {
                limit: t('max', { count: effectiveContinuationLimit(hasGoal ? {} : undefined) }),
              }),
            },
            ...Array.from({ length: 21 }, (_, i) => ({
              value: String(i),
              label: t('max', { count: i }),
            })),
          ]}
        />
      </div>
      <Checkbox
        label={t('investigations')}
        checked={content.parallelInvestigation}
        disabled={disabled}
        onToggle={() => update({ parallelInvestigation: !content.parallelInvestigation })}
      />
      {content.parallelInvestigation ? (
        <p className="text-caption text-muted-foreground">{t('investigationHint')}</p>
      ) : null}
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-caption">
        <dt>{t('calls')}</dt>
        <dd className="m-0 text-muted-foreground">{t(calls ? 'possible' : 'none')}</dd>
      </dl>
    </>
  );
}

function PlaybookSkills({
  content,
  disabled,
  update,
  load,
}: {
  load: PlaybookContext['loadSkills'];
  content: PlaybookContent;
  disabled: boolean;
  update: (patch: Partial<PlaybookContent>) => void;
}) {
  const t = useTranslations('Playbooks');

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const read = useReading(open ? 'skills' : '', '', async () =>
    open && load
      ? (await load()).filter(
          (item) => item.kind === 'skill' && !item.archivedAt && !item.successor,
        )
      : [],
  );
  const key = (skill: PlaybookContent['skills'][number]) => `${skill.resourceHash}:${skill.entry}`;
  const selected = new Set(content.skills.map(key));
  const available = read.value
    ?.filter(
      (item) =>
        !selected.has(key(item)) &&
        item.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()),
    )
    .slice(0, 30);
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span>
          {t('skills')} · {content.skills.length || t('none')}
        </span>
        {load ? (
          <Button
            variant="tertiary"
            size="compact"
            disabled={disabled || content.skills.length >= 64}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t('skillsSelect')}
          </Button>
        ) : null}
      </div>
      {content.skills.map((ref) => (
        <Checkbox
          key={key(ref)}
          checked
          disabled={disabled}
          onToggle={() => update({ skills: content.skills.filter((s) => key(s) !== key(ref)) })}
          label={read.value?.find((item) => key(item) === key(ref))?.name ?? ref.entry}
        />
      ))}
      {open ? (
        <div className="grid gap-1">
          <Input
            aria-label={t('skillsSearch')}
            placeholder={t('skillsSearch')}
            value={filter}
            onChange={(e) => setFilter(e.currentTarget.value)}
          />
          <div className="grid max-h-40 min-w-0 gap-1 overflow-y-auto">
            {available?.map(({ resourceHash, entry, name }) => (
              <Checkbox
                key={key({ resourceHash, entry })}
                label={name}
                disabled={disabled || content.skills.length >= 64}
                checked={false}
                onToggle={() => update({ skills: [...content.skills, { resourceHash, entry }] })}
              />
            ))}
            {read.state === 'failed' ? (
              <p role="alert">{t('skillsMissing')}</p>
            ) : available?.length === 0 ? (
              <span className="text-caption text-muted-foreground">{t('emptySkills')}</span>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

import {
  type ExecutionPurpose,
  PatchPayload,
  type ReasoningPolicy,
  TERMINAL_RUN_STATUSES,
} from '@corral/contracts';
import { investigationAgent, usageTotals } from '@corral/core';
import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useAgentName } from '../run/advisor.ts';
import type { RunSessionStore } from '../run/session.ts';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  fontWeights,
  Input,
  Select,
  Textarea,
} from './index.ts';
import { ReasoningSelect } from './ReasoningSelect.tsx';
import { StatusBadge } from './StatusBadge.tsx';

type PatchKind = PatchPayload['kind'];
type Field = 'prompt' | 'modelProfile' | 'reasoning' | 'criteria' | 'maxSpawns';

export function SettingsPatchPanel({
  session,
  purpose,
}: {
  session: RunSessionStore;
  purpose?: ExecutionPurpose;
}) {
  const t = useTranslations('SettingsPatch');
  const id = useId();
  const snapshot = useStore(session, (s) => s.snapshot);
  const projection = useStore(session, (s) => s.projection);
  const pending = useStore(session, (s) => s.pendingCommandIds.length > 0);
  const [kind, setKind] = useState<PatchKind>('run_limits');
  const [selected, setSelected] = useState(purpose);
  const nameOf = useAgentName(snapshot);
  const [field, setField] = useState<Field>('maxSpawns');
  const [proposed, setProposed] = useState('');
  const [reasoning, setReasoning] = useState<ReasoningPolicy | null>(null);
  const [reasoningModel, setReasoningModel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    payload: PatchPayload;
    revision: number;
    before: string;
    after: string;
    target: string;
    field: Field;
  } | null>(null);
  const criteriaId = projection?.currentCriteriaVersionId;
  const criteriaText = useStore(session, (s) =>
    criteriaId ? s.artifactTexts[criteriaId] : undefined,
  );
  useEffect(() => {
    if (criteriaId) void session.getState().loadArtifact(criteriaId);
  }, [session, criteriaId]);
  if (!snapshot || !projection) return null;
  const terminal = TERMINAL_RUN_STATUSES.has(projection.status);

  const targets = [
    { purpose: 'main', agent: snapshot.main },
    ...(snapshot.advisor ? [{ purpose: 'advisor' as const, agent: snapshot.advisor }] : []),
    ...(snapshot.playbook?.content.parallelInvestigation
      ? [{ purpose: 'inspect' as const, agent: investigationAgent(snapshot.main) }]
      : []),
  ] as const;
  const selectedTarget = targets.find((target) => target.purpose === selected) ?? targets[0];
  const patches = Object.values(projection.patches).sort(
    (a, b) => a.controlRevision - b.controlRevision,
  );
  const settings = patches
    .filter(
      (patch) =>
        patch.kind === 'execution_future' && patch.scope.purpose === selectedTarget.purpose,
    )
    .reduce<Record<string, unknown>>((settings, patch) => Object.assign(settings, patch.after), {
      ...selectedTarget.agent,
    });
  const reasoningProfile =
    projection.modelProfiles[reasoningModel.trim() || String(settings.modelProfile ?? '')];
  const limits = projection.limits ?? snapshot.limits;
  const current =
    kind === 'run_limits'
      ? String(limits.maxSpawns)
      : kind === 'criteria'
        ? criteriaId
          ? (criteriaText ?? t('loadingCriteria'))
          : snapshot.input.criteria.join('\n')
        : field === 'reasoning'
          ? JSON.stringify(settings.reasoning ?? null)
          : String(settings[field] ?? '');
  const target = kind === 'execution_future' ? nameOf(selectedTarget.purpose) : projection.runId;
  const fields: Field[] =
    kind === 'run_limits'
      ? ['maxSpawns']
      : kind === 'execution_future'
        ? ['prompt', 'modelProfile', 'reasoning']
        : ['criteria'];
  const kinds: PatchKind[] = snapshot.main.externalAgentId
    ? ['run_limits', 'criteria']
    : ['run_limits', 'execution_future', 'criteria'];
  const changeKind = (next: PatchKind) => {
    setKind(next);
    setField(
      next === 'run_limits' ? 'maxSpawns' : next === 'execution_future' ? 'prompt' : 'criteria',
    );
    setProposed('');
    setPreview(null);
    setError(null);
  };
  const prepare = () => {
    const value = proposed.trim();
    const candidate =
      kind === 'run_limits'
        ? { kind, changes: { [field]: Number(value) } }
        : kind === 'criteria'
          ? {
              kind,
              baseCriteriaVersionId: criteriaId,
              criteria: value
                .split('\n')
                .map((line) => line.trim())
                .filter(Boolean),
            }
          : field === 'reasoning'
            ? {
                kind,
                purpose: selectedTarget.purpose,
                reasoning,
                ...(reasoningModel.trim() ? { modelProfile: reasoningModel.trim() } : {}),
              }
            : { kind, purpose: selectedTarget.purpose, [field]: value };
    const parsed = PatchPayload.safeParse(candidate);
    if (!parsed.success || !value) {
      setError(t('invalid'));
      return;
    }
    setError(null);
    setPreview({
      payload: parsed.data,
      revision: projection.controlRevision,
      before: current,
      after: value,
      target,
      field,
    });
  };
  const confirm = async () => {
    if (!preview) return;
    try {
      const receipt = await session.getState().sendCommand({
        type: 'patch',
        expectedControlRevision: preview.revision,
        payload: preview.payload,
      });
      if (receipt.status === 'rejected')
        setError(`${receipt.error?.code ?? 'rejected'}: ${receipt.error?.message ?? ''}`);
      else {
        setPreview((current) => (current === preview ? null : current));
        setProposed((current) => (current.trim() === preview.after ? '' : current));
      }
    } catch {
      /* Session keeps the unconfirmed receipt visible. */
    }
  };
  const previewPurpose =
    preview?.payload.kind === 'execution_future' ? preview.payload.purpose : null;
  const liveCount = projection.executionOrder.filter((executionId) => {
    const execution = projection.executions[executionId];
    return (
      execution &&
      execution.purpose === previewPurpose &&
      !['succeeded', 'failed', 'cancelled'].includes(execution.status)
    );
  }).length;
  return (
    <Accordion>
      <AccordionItem value="settings-patch">
        <AccordionTrigger>{t('heading')}</AccordionTrigger>
        <AccordionContent>
          <div className="flex flex-col gap-2 text-caption">
            {!terminal ? (
              <>
                <label htmlFor={`${id}-kind`}>{t('scope')}</label>
                <Select
                  id={`${id}-kind`}
                  label={t('scope')}
                  value={kind}
                  onValueChange={changeKind}
                  options={kinds.map((value) => ({ value, label: t(`kind.${value}`) }))}
                />
                {kind === 'execution_future' ? (
                  <>
                    <label htmlFor={`${id}-purpose`}>{t('purpose')}</label>
                    <Select
                      id={`${id}-purpose`}
                      label={t('purpose')}
                      value={selectedTarget.purpose}
                      onValueChange={(value) => {
                        setSelected(value);
                        setProposed('');
                        setReasoning(null);
                        setReasoningModel('');
                        setPreview(null);
                      }}
                      options={targets.map(({ purpose }) => ({
                        value: purpose,
                        label: nameOf(purpose),
                      }))}
                    />
                  </>
                ) : null}
                <label htmlFor={`${id}-field`}>{t('fieldLabel')}</label>
                <Select
                  id={`${id}-field`}
                  label={t('fieldLabel')}
                  value={field}
                  onValueChange={(value) => {
                    setField(value);
                    setProposed('');
                    setPreview(null);
                  }}
                  options={fields.map((value) => ({ value, label: t(`field.${value}`) }))}
                />
                <p className="text-muted-foreground">
                  {t('current')}: <span className="whitespace-pre-wrap break-words">{current}</span>
                </p>
                {field === 'reasoning' ? (
                  <>
                    <ReasoningSelect
                      value={reasoning}
                      provider={reasoningProfile?.provider}
                      capabilities={reasoningProfile?.reasoning}
                      onChange={(value) => {
                        setReasoning(value);
                        setProposed(value?.mode === 'fixed' ? value.level : (value?.mode ?? ''));
                        setPreview(null);
                      }}
                    />
                    <label htmlFor={`${id}-reasoning-model`} className="flex flex-col gap-1">
                      {t('reasoningModel')}
                      <Input
                        id={`${id}-reasoning-model`}
                        placeholder={String(settings.modelProfile ?? '')}
                        value={reasoningModel}
                        onChange={(event) => {
                          setReasoningModel(event.target.value);
                          setPreview(null);
                        }}
                      />
                    </label>
                  </>
                ) : (
                  <>
                    <label htmlFor={`${id}-value`}>{t('proposed')}</label>
                    <Textarea
                      id={`${id}-value`}
                      value={proposed}
                      onChange={(event) => {
                        setProposed(event.target.value);
                        setPreview(null);
                      }}
                      rows={3}
                    />
                  </>
                )}
                <Button
                  type="button"
                  disabled={
                    pending ||
                    !proposed.trim() ||
                    (kind === 'criteria' && (!criteriaId || criteriaText === undefined))
                  }
                  onClick={prepare}
                  variant="secondary"
                >
                  {t('preview')}
                </Button>
                {error ? (
                  <p role="alert" className="text-danger">
                    {error}
                  </p>
                ) : null}
                {preview ? (
                  <div
                    className="flex flex-col gap-2 rounded-sm border border-primary p-2"
                    data-testid="patch-preview"
                  >
                    <h4 style={{ fontVariationSettings: fontWeights.semibold }}>{t('diff')}</h4>
                    <p>
                      {t('target', { target: preview.target })} · {t(`field.${preview.field}`)}
                    </p>
                    <dl className="flex flex-col gap-1">
                      <dt className="text-muted-foreground">{t('current')}</dt>
                      <dd className="whitespace-pre-wrap break-words">{preview.before}</dd>
                      <dt className="text-muted-foreground">{t('proposed')}</dt>
                      <dd className="whitespace-pre-wrap break-words">{preview.after}</dd>
                    </dl>
                    <p>{t(`boundary.${preview.payload.kind}`)}</p>
                    <p>
                      {preview.payload.kind === 'execution_future'
                        ? t('unchanged', { count: liveCount })
                        : t('snapshotsUnchanged')}
                    </p>
                    <p>{t('spent', { spent: usageTotals(projection).outputTokens })}</p>
                    {projection.controlRevision !== preview.revision ? (
                      <p role="alert" className="text-warning">
                        {t('stale')}
                      </p>
                    ) : null}
                    <Button
                      type="button"
                      disabled={pending || projection.controlRevision !== preview.revision}
                      onClick={() => void confirm()}
                      variant="primary"
                    >
                      {t('confirm')}
                    </Button>
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-muted-foreground">{t('finished')}</p>
            )}
            {patches.length > 0 ? (
              <div className="flex flex-col gap-1">
                <h4 style={{ fontVariationSettings: fontWeights.semibold }}>{t('history')}</h4>
                {patches.map((patch) => (
                  <div key={patch.patchId} className="border-b border-border py-2 last:border-0">
                    <p>
                      <span className="font-mono">{patch.patchId}</span> · {t(`kind.${patch.kind}`)}{' '}
                      · <StatusBadge status="applied" />
                    </p>
                    <p>
                      {t('target', {
                        target: patch.scope.purpose
                          ? nameOf(patch.scope.purpose)
                          : projection.runId,
                      })}
                    </p>
                    <p>{t('committed', { revision: patch.controlRevision })}</p>
                    <p>
                      {patch.executionIds.length > 0
                        ? t('activated', {
                            targets: patch.executionIds.join(', '),
                          })
                        : t('notActivated')}
                    </p>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

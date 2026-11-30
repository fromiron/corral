import { type LoopNode, type RegisteredCheck, ReviewRecipeRevision } from '@corral/contracts';
import { reviewCriteriaHash } from '@corral/core';
import { useStudioStores } from '@corral/react';
import { Button, Checkbox, fontWeights, Input, Select, Textarea } from '@corral/react/design-kit';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useServices } from '../services.tsx';

export function LoopRecipeSettings({ node, projectId }: { node: LoopNode; projectId: string }) {
  const { editor } = useStudioStores(),
    { harnesses: api } = useServices();
  const definition = useStore(editor, (state) => state.draft.definition);
  const t = useTranslations('Recipe');
  const members = definition.nodes.flatMap((item) =>
    item.type === 'agent' && item.parentId === node.id ? [item] : [],
  );
  const candidates = members.filter(
    (item) => definition.roles.find((role) => role.id === item.roleId)?.outputContract !== 'review',
  );
  const reviewers = members.filter(
    (item) => definition.roles.find((role) => role.id === item.roleId)?.outputContract === 'review',
  );
  const [values, setValues] = useState<ReviewRecipeRevision>(
    () =>
      node.reviewRecipe ?? {
        recipeId: `recipe_${node.id}`,
        revision: 1,
        criteriaHash: reviewCriteriaHash(definition.input.criteria),
        candidateNodeId: candidates[0]?.id ?? '',
        evaluatorRoleId: reviewers[0]?.roleId ?? '',
        checkIds: [],
        criteriaFiles: [],
        // A recipe Loop exhausts at its cap; an unlimited one starts from one attempt.
        maxAttempts: Math.min(10, node.maxIterations ?? 1),
        maxRepairs: Math.max(0, Math.min(10, node.maxIterations ?? 1) - 1),
      },
  );
  const [paths, setPaths] = useState(
    (node.reviewRecipe?.criteriaFiles ?? []).map((file) => file.path).join('\n'),
  );
  const [checks, setChecks] = useState<RegisteredCheck[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    if (!api) return;
    let active = true;
    void api.projectTools(projectId).then(
      (config) => {
        if (active) setChecks(config?.checks ?? []);
      },
      () => {
        if (active) setError(t('loadFailed'));
      },
    );
    return () => {
      active = false;
    };
  }, [api, projectId, t]);
  async function save() {
    const criteriaHash = reviewCriteriaHash(definition.input.criteria);
    setBusy(true);
    setError('');
    try {
      const selectedPaths = paths
        .split('\n')
        .map((path) => path.trim())
        .filter(Boolean);
      if (selectedPaths.length && !api) throw new Error(t('filesNeedServer'));
      const criteriaFiles =
        selectedPaths.length && api ? await api.criteriaFiles(projectId, selectedPaths) : [];
      const parsed = ReviewRecipeRevision.safeParse({
        ...values,
        revision: (node.reviewRecipe?.revision ?? 0) + 1,
        criteriaHash,
        criteriaFiles,
      });
      if (!parsed.success) throw new Error(t('invalid'));
      const current = editor.getState().draft.definition;
      const currentNode = current.nodes.find((item) => item.id === node.id);
      if (
        currentNode?.type !== 'loop' ||
        JSON.stringify(currentNode.reviewRecipe) !== JSON.stringify(node.reviewRecipe) ||
        reviewCriteriaHash(current.input.criteria) !== criteriaHash
      )
        throw new Error(t('changed'));
      editor.getState().updateNode(node.id, { reviewRecipe: parsed.data });
    } catch (error) {
      setError(error instanceof Error ? error.message : t('invalid'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="flex flex-col gap-2 border-y border-border py-3">
      <legend className="text-subtitle" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('heading')}
      </legend>
      {node.reviewRecipe ? (
        <p role="status" className="text-caption">
          {t('pinned', { revision: node.reviewRecipe.revision })}
        </p>
      ) : null}
      <div className="flex flex-col gap-1 text-caption">
        <span>{t('candidate')}</span>
        <Select
          label={t('candidate')}
          value={values.candidateNodeId}
          disabled={busy}
          options={[
            { value: '', label: t('choose') },
            ...candidates.map((item) => ({ value: item.id, label: item.label })),
          ]}
          onValueChange={(candidateNodeId) => setValues((value) => ({ ...value, candidateNodeId }))}
        />
      </div>
      <div className="flex flex-col gap-1 text-caption">
        <span>{t('evaluator')}</span>
        <Select
          label={t('evaluator')}
          value={values.evaluatorRoleId}
          disabled={busy}
          options={[
            { value: '', label: t('choose') },
            ...reviewers.map((item) => ({ value: item.roleId, label: item.label })),
          ]}
          onValueChange={(evaluatorRoleId) => setValues((value) => ({ ...value, evaluatorRoleId }))}
        />
      </div>
      <p className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('criteria')}
      </p>
      <ul className="list-disc pl-4 text-caption">
        {definition.input.criteria.map((criterion) => (
          <li key={criterion}>{criterion}</li>
        ))}
      </ul>
      {node.reviewRecipe &&
      node.reviewRecipe.criteriaHash !== reviewCriteriaHash(definition.input.criteria) ? (
        <p role="alert" className="text-caption text-warning">
          {t('criteriaChanged')}
        </p>
      ) : null}
      {(
        [
          ['maxAttempts', 1, 10],
          ['maxRepairs', 0, 9],
        ] as const
      ).map(([key, min, max]) => (
        <label key={key} className="flex flex-col gap-1 text-caption">
          {t(key)}
          <Input
            type="number"
            min={min}
            max={max}
            value={Number.isNaN(values[key]) ? '' : values[key]}
            onChange={(event) =>
              setValues((value) => ({ ...value, [key]: event.target.valueAsNumber }))
            }
          />
        </label>
      ))}
      <p className="text-caption text-muted-foreground">{t('limitsHint')}</p>
      <p className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
        {t('checks')}
      </p>
      {checks.map((check) => (
        <Checkbox
          key={check.id}
          label={check.name}
          checked={values.checkIds.includes(check.id)}
          onToggle={() =>
            setValues((value) => ({
              ...value,
              checkIds: value.checkIds.includes(check.id)
                ? value.checkIds.filter((id) => id !== check.id)
                : [...value.checkIds, check.id],
            }))
          }
        />
      ))}
      {values.checkIds
        .filter((id) => !checks.some((check) => check.id === id))
        .map((id) => (
          <Checkbox
            key={id}
            label={t('missingCheck', { id })}
            checked
            onToggle={() =>
              setValues((value) => ({
                ...value,
                checkIds: value.checkIds.filter((item) => item !== id),
              }))
            }
          />
        ))}
      <p className="text-caption text-muted-foreground">{t('checksHint')}</p>
      <label className="flex flex-col gap-1 text-caption">
        {t('files')}
        <Textarea rows={2} value={paths} onChange={(event) => setPaths(event.target.value)} />
      </label>
      <p className="text-caption text-muted-foreground">{t('filesHint')}</p>
      {error ? (
        <p role="alert" className="text-caption text-danger">
          {error}
        </p>
      ) : null}
      <Button
        size="compact"
        disabled={!values.candidateNodeId || !values.evaluatorRoleId}
        onClick={() => void save()}
      >
        {t('save')}
      </Button>
      {node.reviewRecipe ? (
        <Button
          size="compact"
          variant="ghost"
          onClick={() => editor.getState().updateNode(node.id, { reviewRecipe: null })}
        >
          {t('remove')}
        </Button>
      ) : null}
    </fieldset>
  );
}

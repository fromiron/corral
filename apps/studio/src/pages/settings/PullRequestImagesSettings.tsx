import {
  PullRequestImagesBranch,
  PullRequestImagesConfig,
  type PullRequestImagesInspection,
} from '@corral/contracts';
import { Button, Input, Select } from '@corral/react/components';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { failureText } from '../../workbench/automation.ts';
import { REPOSITORY_EXAMPLE, useImageReason } from '../../workbench/pullRequestImages.ts';
import { useReading } from '../../workbench/reading.ts';
import { useSettingsForm, useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';

type Mode = PullRequestImagesConfig['mode'];
type Draft = { mode: Mode; repository: string; branch: string };

const MODES: Mode[] = ['off', 'same_repo_branch', 'dedicated_repo'];
const DEFAULT_BRANCH = 'corral-proof-assets';

const draftOf = (config: PullRequestImagesConfig): Draft => ({
  mode: config.mode,
  repository: config.mode === 'dedicated_repo' ? config.repository : '',
  branch: config.mode === 'off' ? DEFAULT_BRANCH : config.branch,
});

const configOf = (draft: Draft): PullRequestImagesConfig =>
  draft.mode === 'off'
    ? { mode: 'off' }
    : draft.mode === 'same_repo_branch'
      ? { mode: 'same_repo_branch', branch: draft.branch.trim() }
      : {
          mode: 'dedicated_repo',
          repository: draft.repository.trim(),
          branch: draft.branch.trim(),
        };

export function PullRequestImagesSettings({
  projectId,
  onConfig,
}: {
  projectId: string;
  onConfig?: (config: PullRequestImagesConfig) => void;
}) {
  const t = useTranslations('PullRequestImages');
  const reasonText = useImageReason();
  const heading = useId();
  const branchHint = useId();
  const { automation } = useServices();
  const runTask = useSettingsTask(`pr-images:${projectId}`);
  const read = useReading(`pr-images:${projectId}`, '', () =>
    automation ? automation.prImages(projectId) : Promise.resolve(null),
  );
  const [saved, setSaved] = useState<PullRequestImagesConfig | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [inspection, setInspection] = useState<PullRequestImagesInspection | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const loaded = 'value' in read ? read.value : null;
  const config = saved ?? loaded?.config ?? null;
  const current = draft ?? (config ? draftOf(config) : null);
  const candidate = current ? configOf(current) : null;
  const valid = Boolean(candidate && PullRequestImagesConfig.safeParse(candidate).success);
  const dirty = Boolean(
    config && candidate && JSON.stringify(candidate) !== JSON.stringify(config),
  );
  const failure = (cause: unknown) => {
    const { reason } = cause as { reason?: string };
    setError(reasonText(reason, current?.branch) ?? failureText(cause));
  };
  const save = async (next: Draft) => {
    if (!automation) return false;
    setBusy(true);
    setError('');
    try {
      const result = await runTask(() => automation.savePrImages(projectId, configOf(next)));
      setSaved(result.config);
      onConfig?.(result.config);
      setDraft(null);
      setInspection(result.config.mode === 'off' ? null : result.inspection);
      return true;
    } catch (cause) {
      failure(cause);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const check = async () => {
    if (!automation) return;
    setBusy(true);
    setError('');
    try {
      const result = await runTask(() => automation.checkPrImages(projectId));
      setSaved(result.config);
      onConfig?.(result.config);
      setInspection(result.config.mode === 'off' ? null : result.inspection);
    } catch (cause) {
      failure(cause);
    } finally {
      setBusy(false);
    }
  };
  useSettingsForm({
    dirty,
    pending: busy,
    save: () => (current && valid ? save(current) : Promise.resolve(false)),
  });
  if (!automation || !loaded?.originRepository || !config || !current) return null;
  const choose = (mode: Mode) => {
    setError('');
    if (mode === 'off' && config.mode !== 'off') {
      setDraft({ ...current, mode });
      void save({ ...current, mode });
    } else setDraft(mode === config.mode ? null : { ...current, mode });
  };
  const edit = (field: 'repository' | 'branch', value: string) =>
    setDraft({ ...current, [field]: value });
  const branchInvalid =
    current.branch.trim() !== '' &&
    !PullRequestImagesBranch.safeParse(current.branch.trim()).success;
  const shown = dirty || busy ? null : inspection;
  const refusal = shown ? reasonText(shown.errorReason, shown.branch) : null;
  const facts = shown
    ? [
        shown.visibility ? t(`visibility.${shown.visibility}`) : null,
        !refusal && (shown.branchState === 'absent' || shown.branchState === 'marker_verified')
          ? t(`branchState.${shown.branchState}`, { branch: shown.branch ?? '' })
          : null,
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  return (
    <section
      className="settings-row flex-wrap"
      aria-labelledby={heading}
      aria-busy={busy || undefined}
      data-pr-images={config.mode}
    >
      <div>
        <h3 id={heading}>{t('title')}</h3>
      </div>
      <Select
        label={t('title')}
        value={current.mode}
        disabled={busy}
        onValueChange={choose}
        options={MODES.map((mode) => ({ value: mode, label: t(`modes.${mode}`) }))}
      />
      {current.mode === 'off' ? null : (
        <form
          className="flex w-full min-w-0 basis-full flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (dirty && valid && !busy) void save(current);
          }}
        >
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            {current.mode === 'dedicated_repo' ? (
              <label className="flex min-w-0 flex-col gap-1">
                {t('repository')}
                <Input
                  name="pr-images-repository"
                  value={current.repository}
                  placeholder={t('repositoryHint', { example: REPOSITORY_EXAMPLE })}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  onChange={(event) => edit('repository', event.target.value)}
                />
              </label>
            ) : null}
            <label className="flex min-w-0 flex-col gap-1">
              {t('branch')}
              <Input
                name="pr-images-branch"
                value={current.branch}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                aria-invalid={branchInvalid || undefined}
                aria-describedby={branchInvalid ? branchHint : undefined}
                onChange={(event) => edit('branch', event.target.value)}
              />
            </label>
          </div>
          {branchInvalid ? (
            <p id={branchHint} className="text-caption text-destructive">
              {t('branchInvalid')}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={busy || !dirty || !valid}>
              {t('save')}
            </Button>
            {dirty || config.mode === 'off' ? null : (
              <Button variant="tertiary" disabled={busy} onClick={() => void check()}>
                {t('checkAgain')}
              </Button>
            )}
          </div>
          {shown?.resolvedRepository && shown.branch ? (
            <p className="font-mono text-caption wrap-anywhere">
              {t('destination', { repository: shown.resolvedRepository, branch: shown.branch })}
            </p>
          ) : null}
          <div role="status" className="flex flex-col gap-1 empty:hidden">
            {busy ? <p>{t('checking')}</p> : null}
            {facts ? <p>{facts}</p> : null}
            {refusal ? <p className="text-destructive">{refusal}</p> : null}
          </div>
        </form>
      )}
      {error ? (
        <p role="alert" className="w-full basis-full text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

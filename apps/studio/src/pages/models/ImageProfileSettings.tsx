import type { ModelProfileView } from '@corral/client';
import { ImageGenerationProfile } from '@corral/contracts';
import { BusyStatus, Button, fontWeights, Input, Select } from '@corral/react/components';
import { Plus } from '@corral/react/icons';
import { useEffect, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { type ImageProfilesView, imageProfilesApi } from '../../image-profiles-api.ts';
import { SettingsEmpty, SettingsGroup } from '../../workbench/SettingsGroup.tsx';
import { useSettingsForm, useSettingsTask } from '../../workbench/SettingsLifecycle.tsx';
import { useConfirmFocus } from '../../workbench/useConfirmFocus.ts';
import { imageProfilesChanged } from '../../workbench/useImageProfiles.ts';
import { imageProfileIdFor } from './modelConnections.ts';

/** Image operations have their own explicit provider model and spend limits. */
export function ImageProfileSettings({ modelProfiles }: { modelProfiles: ModelProfileView[] }) {
  const t = useTranslations('ImageProfiles');
  const ids = useId();
  const [data, setData] = useState<ImageProfilesView | null>(null);
  const [draft, setDraft] = useState<ImageGenerationProfile | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const focus = useConfirmFocus();
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    let active = true;
    void imageProfilesApi
      .list()
      .then((next) => {
        if (active) setData(next);
      })
      .catch((failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : t('failed'));
      });
    return () => {
      active = false;
    };
  }, [t]);
  const runSettingsTask = useSettingsTask('image-profiles');
  useSettingsForm({ dirty: draft !== null, pending: busy, save: saveDraft });
  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      await runSettingsTask(action);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('failed'));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const takenIds = () => data?.profiles.map((profile) => profile.profileId) ?? [];
  // A new id follows the connection and the image model. A saved id stays, so roles that name it
  // keep resolving.
  function idFor(next: ImageGenerationProfile): string {
    if (editingId) return next.profileId;
    if (!next.modelProfileId || !next.modelId) return '';
    return imageProfileIdFor(next.modelProfileId, next.modelId, takenIds());
  }
  async function saveDraft() {
    if (!draft || busy) return false;
    const ready = { ...draft, profileId: idFor(draft) };
    setSaving(true);
    const done = await act(async () => {
      const parsed = ImageGenerationProfile.safeParse(ready);
      if (!parsed.success) throw new Error(t('invalid'));
      if (!editingId && data?.profiles.some((profile) => profile.profileId === ready.profileId))
        throw new Error(t('duplicate'));
      await imageProfilesApi.save(parsed.data);
      setData(await imageProfilesApi.list());
      imageProfilesChanged();
      setDraft(null);
      setEditingId(null);
      setSaved(true);
    });
    setSaving(false);
    return done;
  }

  return (
    <SettingsGroup
      bare
      title={t('heading')}
      count={data?.profiles.length || undefined}
      aside={
        <Button
          variant="tertiary"
          size="compact"
          disabled={busy || !data || draft !== null}
          onClick={() => {
            setDraft({
              profileId: '',
              modelProfileId: '',
              modelId: '',
              api: 'openai-images',
              timeoutMs: 120000,
            });
            setEditingId(null);
            setDeleteId(null);
            setSaved(false);
          }}
        >
          <Plus aria-hidden />
          {t('add')}
        </Button>
      }
    >
      {error ? (
        <p role="alert" className="text-body text-destructive">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p role="status" className="text-body">
          {t('saved')}
        </p>
      ) : null}
      {!data && !error ? (
        <p role="status" className="text-body text-muted-foreground">
          {t('loading')}
        </p>
      ) : null}
      {data && !data.profiles.length && !draft ? <SettingsEmpty>{t('empty')}</SettingsEmpty> : null}
      {data?.profiles.length ? (
        <ul className="settings-box m-0 list-none p-0">
          {data.profiles.map((profile) => (
            <li
              key={profile.profileId}
              className="flex flex-wrap items-center gap-2 px-4 py-3 text-body"
            >
              <div className="min-w-0 flex-1">
                <p className="break-words" style={{ fontVariationSettings: fontWeights.semibold }}>
                  {profile.profileId}
                </p>
                <p className="break-words text-caption text-muted-foreground">
                  {profile.modelId} · {profile.modelProfileId}
                </p>
                {data.statuses?.[profile.profileId]?.available === false ? (
                  <p className="text-caption text-warning">
                    {data.statuses[profile.profileId]?.reason ?? t('unavailable')}
                  </p>
                ) : null}
              </div>
              <Button
                variant="tertiary"
                size="compact"
                disabled={busy}
                onClick={() => {
                  setDraft(profile);
                  setEditingId(profile.profileId);
                  setDeleteId(null);
                  setSaved(false);
                }}
              >
                {t('edit')}
              </Button>
              {deleteId === profile.profileId ? (
                <>
                  <Button
                    variant="tertiary"
                    size="compact"
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await imageProfilesApi.remove(profile.profileId);
                        setData(await imageProfilesApi.list());
                        imageProfilesChanged();
                        setDeleteId(null);
                        if (editingId === profile.profileId) {
                          setDraft(null);
                          setEditingId(null);
                        }
                      })
                    }
                  >
                    {t('confirmDelete')}
                  </Button>
                  <Button
                    ref={focus.answer}
                    variant="ghost"
                    size="compact"
                    disabled={busy}
                    onClick={() => {
                      focus.cancelled();
                      setDeleteId(null);
                    }}
                  >
                    {t('cancel')}
                  </Button>
                </>
              ) : (
                <Button
                  ref={focus.opener}
                  variant="ghost"
                  size="compact"
                  disabled={busy}
                  onClick={() => setDeleteId(profile.profileId)}
                >
                  {t('delete')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {draft ? (
        <form
          className="settings-box flex flex-col gap-3 !p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveDraft();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <dl className="m-0 flex flex-col gap-1 text-caption">
              <dt>{t('id')}</dt>
              <dd
                className={`m-0 break-all font-mono text-body ${idFor(draft) ? 'text-foreground' : 'text-muted-foreground'}`}
              >
                {idFor(draft) || t('idPending')}
              </dd>
            </dl>
            <div className="flex flex-col gap-1 text-caption">
              <span aria-hidden="true">{t('providerProfile')}</span>
              <Select
                label={t('providerProfile')}
                value={draft.modelProfileId || null}
                placeholder={t('selectProfile')}
                disabled={busy}
                onValueChange={(modelProfileId) => setDraft({ ...draft, modelProfileId })}
                options={[
                  ...(draft.modelProfileId &&
                  !modelProfiles.some((profile) => profile.profileId === draft.modelProfileId)
                    ? [
                        {
                          value: draft.modelProfileId,
                          label: `${draft.modelProfileId} (${t('unavailable')})`,
                        },
                      ]
                    : []),
                  ...modelProfiles.map((profile) => ({
                    value: profile.profileId,
                    label: profile.profileId,
                  })),
                ]}
              />
              {/* Image generation is authorized by an API key only, never a subscription. */}
              {modelProfiles.find((profile) => profile.profileId === draft.modelProfileId)
                ?.method === 'oauth' ? (
                <p className="text-destructive">{t('needsApiKey')}</p>
              ) : null}
            </div>
            <div className="flex flex-col gap-1 text-caption">
              <label htmlFor={`${ids}-model`}>{t('model')}</label>
              <Input
                nativeInput
                id={`${ids}-model`}
                value={draft.modelId}
                disabled={busy}
                required
                maxLength={200}
                aria-describedby={`${ids}-model-hint`}
                onChange={(event) => setDraft({ ...draft, modelId: event.target.value })}
              />
              <span id={`${ids}-model-hint`} className="text-muted-foreground">
                {t('modelHint')}
              </span>
            </div>
            <label htmlFor={`${ids}-timeout`} className="flex flex-col gap-1 text-caption">
              {t('timeout')}
              <Input
                nativeInput
                id={`${ids}-timeout`}
                type="number"
                min={1}
                max={600}
                step={1}
                value={Number.isFinite(draft.timeoutMs) ? draft.timeoutMs / 1000 : ''}
                disabled={busy}
                required
                onChange={(event) =>
                  setDraft({ ...draft, timeoutMs: event.target.valueAsNumber * 1000 })
                }
              />
            </label>
          </div>
          <div className="flex gap-2">
            <Button
              type="submit"
              variant="tertiary"
              size="compact"
              loading={saving}
              disabled={busy}
            >
              {t('save')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="compact"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setEditingId(null);
              }}
            >
              {t('cancel')}
            </Button>
          </div>
        </form>
      ) : null}
      <BusyStatus busy={saving}>{t('saving')}</BusyStatus>
    </SettingsGroup>
  );
}

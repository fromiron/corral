import type { HarnessDefault, HarnessProfileRevision, HarnessProfileView } from '@corral/contracts';
import { Button, Select } from '@corral/react/components';
import { ArrowUpRight } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { useSettingsNavigation } from '../navigation.ts';
import { useReading } from '../reading.ts';
import { useSettingsTask } from '../SettingsLifecycle.tsx';

export const HARNESS_CHANGED = 'corral:harness-changed';
export const bindingKey = (binding: HarnessDefault['binding']) =>
  binding ? `${binding.profileId}:${binding.revision}` : '';

export function HarnessDefaultRow({ projectId }: { projectId: string }) {
  const { harnesses: api } = useServices();
  const navigation = useSettingsNavigation();
  const t = useTranslations('Harness');
  const run = useSettingsTask(`default:project:${projectId}`);
  const [saved, setSaved] = useState<HarnessDefault | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const read = useReading(`harness-default:${projectId}`, '', async () => {
    if (!api) return null;
    const [value, profiles] = await Promise.all([
      api.default('project', projectId),
      api.profileManagement(),
    ]);
    const listed = profiles.some((profile) => bindingKey(profile) === bindingKey(value.binding));
    const pinned: HarnessProfileRevision | null =
      value.binding && !listed ? await api.profile(value.binding).catch(() => null) : null;
    return { value, profiles, pinned };
  });
  if (!api) return null;
  const current = saved ?? read.value?.value ?? null;
  const profiles: HarnessProfileView[] = read.value?.profiles ?? [];
  const pinned = read.value?.pinned;
  const chosen = pending ?? bindingKey(current?.binding ?? null);
  const listed = profiles.filter(
    (profile) => !profile.archivedAt || bindingKey(profile) === chosen,
  );
  const choose = async (next: string) => {
    if (!current || pending !== null || next === chosen) return;
    const picked = profiles.find((profile) => bindingKey(profile) === next);
    setPending(next);
    setFailed(false);
    try {
      setSaved(
        await run(() =>
          api.setDefault(
            current,
            picked ? { profileId: picked.profileId, revision: picked.revision } : null,
          ),
        ),
      );
      window.dispatchEvent(new Event(HARNESS_CHANGED));
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  };
  const missing =
    current?.binding &&
    !listed.some((profile) => bindingKey(profile) === bindingKey(current.binding))
      ? [
          {
            value: bindingKey(current.binding),
            label: `${pinned?.name ?? current.binding.profileId} · r${current.binding.revision}`,
          },
        ]
      : [];
  return (
    <section className="settings-row">
      <div>
        <h3>{t('newConversations')}</h3>
        {failed || read.state === 'failed' ? (
          <p role="alert" className="text-destructive">
            {t(failed ? 'error' : 'loadFailed')}
          </p>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <Select
          label={t('newConversations')}
          value={chosen}
          placeholder={t('personal')}
          disabled={!current || pending !== null}
          onValueChange={(value) => void choose(value)}
          options={[
            { value: '', label: t('personal') },
            ...missing,
            ...listed.map((profile) => ({ value: bindingKey(profile), label: profile.name })),
          ]}
        />
        <Button
          variant="ghost"
          size="icon-compact"
          aria-label={t('openInLibrary')}
          render={<Link {...navigation.link('harness', projectId, chosen || undefined)} />}
        >
          <ArrowUpRight aria-hidden />
        </Button>
      </div>
    </section>
  );
}

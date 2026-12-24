import { EmptyState } from '@corral/react/components';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { SkillManager } from '../../workbench/harness/SkillManager.tsx';

export function LibrarySkills({ toolbar }: { toolbar: HTMLElement | null }) {
  const { harnesses } = useServices();
  const t = useTranslations('Library');
  if (!harnesses) return <EmptyState title={t('localOnly')} />;
  return <SkillManager api={harnesses} toolbar={toolbar} />;
}

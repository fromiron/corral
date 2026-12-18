import type { PlaybookRef, PlaybookSnapshot } from '@corral/contracts';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';

export function usePlaybookName() {
  const t = useTranslations('Playbooks');
  return useCallback(
    (playbook?: PlaybookRef | PlaybookSnapshot | null) => {
      if (!playbook) return t('conversation');
      const key = `names.${playbook.id}`;
      if (playbook.scope === 'builtin' && t.has(key)) return t(key);
      return 'content' in playbook ? playbook.content.name : playbook.id;
    },
    [t],
  );
}

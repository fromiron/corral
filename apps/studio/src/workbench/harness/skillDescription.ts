import { builtinSkillName } from '@corral/core';
import { useTranslations } from 'use-intl';

export function useSkillDescription() {
  const t = useTranslations('BuiltinSkills');
  return (resourceHash: string, entry: string, description: string) => {
    const name = builtinSkillName({ resourceHash, entry });
    return name && t.has(name) ? t(name) : description;
  };
}

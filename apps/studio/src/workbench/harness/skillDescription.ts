import { BUILTIN_SKILLS } from '@corral/core';
import { useTranslations } from 'use-intl';

export function useSkillDescription() {
  const t = useTranslations('BuiltinSkills');
  return (resourceHash: string, entry: string, description: string) => {
    const name = BUILTIN_SKILLS.find(
      (skill) => skill.resourceHash === resourceHash && skill.entry === entry,
    )?.name;
    return name && t.has(name) ? t(name) : description;
  };
}

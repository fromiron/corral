import type { AttemptGroupMember } from '@corral/contracts';
import { modelNameAlone } from '@corral/core';
import { externalAttemptModel } from '@corral/react';
import type { ProfileInfo } from './useModels.ts';

export function attemptMemberModel(member: AttemptGroupMember, profiles: ProfileInfo[] | null) {
  if (member.externalAgent) return externalAttemptModel([member.externalAgent]);
  if (!member.modelProfile) return null;
  const profile = profiles?.find(({ profileId }) => profileId === member.modelProfile);
  return {
    name: (profile && modelNameAlone(profile)) ?? profile?.label ?? member.modelProfile,
    key: member.modelProfile,
  };
}

import type { ModelProfileView } from '@corral/server';

export class MeetingProfileError extends Error {}

export function requireMeetingProfiles(
  profiles: ModelProfileView[],
  required: Record<string, readonly string[]>,
) {
  const byId = new Map(profiles.map((profile) => [profile.profileId, profile]));
  const issues: string[] = [];
  for (const [variable, ids] of Object.entries(required)) {
    for (const id of new Set(ids)) {
      const profile = byId.get(id);
      if (!profile?.available)
        issues.push(`${variable}: ${id} is ${profile ? 'unavailable' : 'missing'}`);
    }
  }
  if (issues.length) {
    const available = profiles.filter((profile) => profile.available).map((p) => p.profileId);
    throw new MeetingProfileError(
      `Set the meeting profile overrides (${issues.join('; ')}). Available profile IDs: ${available.join(', ') || '(none)'}.`,
    );
  }
  return byId;
}

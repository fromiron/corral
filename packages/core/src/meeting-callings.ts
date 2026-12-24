import { type MeetingConfig, type MeetingParticipant, SECRETARY_ID } from '@corral/contracts';

export type ModelNames = (profileId: string) => readonly string[];

export interface MeetingCalling {
  participantId: string;
  calling: string;
}

export type CallableParticipant = Pick<MeetingParticipant, 'participantId' | 'name' | 'aliases'> & {
  modelProfile?: string;
};

export const SECRETARY_CALLINGS = [SECRETARY_ID, '비서'];

export const secretaryCallings = ({ secretary }: Pick<MeetingConfig, 'secretary'>) => [
  ...SECRETARY_CALLINGS,
  ...(secretary.name ? [callingKey(secretary.name)] : []),
];

export const callingKey = (text: string) => text.normalize('NFC').toLowerCase();

const longestFirst = (a: MeetingCalling, b: MeetingCalling) => b.calling.length - a.calling.length;

export function meetingCallings(
  participants: readonly CallableParticipant[],
  options: { ids?: boolean; modelNames?: ModelNames | undefined } = {},
): MeetingCalling[] {
  const named = participants.flatMap(({ participantId, name, aliases }) =>
    [name, ...(aliases ?? [])].map((calling) => ({ participantId, calling: callingKey(calling) })),
  );
  const identified = participants.map(({ participantId }) => ({
    participantId,
    calling: callingKey(participantId),
  }));
  const explicit = new Set([
    ...[...named, ...identified].map(({ calling }) => calling),
    ...SECRETARY_CALLINGS.map(callingKey),
  ]);
  const holders = new Map<string, Set<string>>();
  for (const { participantId, modelProfile } of participants) {
    if (!modelProfile) continue;
    for (const shown of [modelProfile, ...(options.modelNames?.(modelProfile) ?? [])]) {
      const calling = callingKey(shown.trim());
      if (calling) holders.set(calling, (holders.get(calling) ?? new Set()).add(participantId));
    }
  }
  const byModel = [...holders]
    .filter(([calling, owners]) => owners.size === 1 && !explicit.has(calling))
    .map(([calling, owners]) => ({ participantId: [...owners][0]!, calling }));
  return [...named, ...(options.ids ? identified : []), ...byModel]
    .filter(({ calling }) => calling)
    .sort(longestFirst);
}

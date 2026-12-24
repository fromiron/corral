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

export interface TypedMention {
  participantId: string | null;
  start: number;
  end: number;
}

export const FILE_LINE_REFERENCE =
  /(?<![\p{L}\p{N}_])@(?:"(?:[^"\\]|\\.)+"|(?:(?![,.;:!?()[\]{}*]@)[^\s"])+?):L[1-9]\d*(?:-L[1-9]\d*)?(?![\p{N}A-Za-z_])/gu;

export function typedMentions(
  text: string,
  config: Pick<MeetingConfig, 'participants' | 'secretary'>,
  modelNames?: ModelNames,
): TypedMention[] {
  const names = [
    ...secretaryCallings(config).map((calling) => ({ calling, participantId: SECRETARY_ID })),
    ...meetingCallings(config.participants, { ids: true, modelNames }),
  ].sort(longestFirst);
  const written = text
    .normalize('NFC')
    .replace(FILE_LINE_REFERENCE, (reference) => ' '.repeat(reference.length));
  return [...written.matchAll(/(?<![\p{L}\p{N}_])@/gu)].map(({ index }) => {
    const rest = written.slice(index + 1).toLowerCase();
    const found = names.find(
      ({ calling }) =>
        rest.startsWith(calling) &&
        (!rest[calling.length] || /[\s,.;:!?()[\]{}*]/u.test(rest[calling.length]!)),
    );
    return {
      participantId: found?.participantId ?? null,
      start: index,
      end: index + 1 + (found?.calling.length ?? 0),
    };
  });
}

export function withoutTypedMentions(
  text: string,
  config: Pick<MeetingConfig, 'participants' | 'secretary'>,
  drop: (participantId: string) => boolean,
) {
  const dropped = typedMentions(text, config).filter(
    ({ participantId }) => participantId !== null && drop(participantId),
  );
  if (!dropped.length) return text;
  const written = text.normalize('NFC');
  return dropped.reduceRight((left, { start, end }) => {
    const after = left.slice(end);
    return left.slice(0, start) + (/^ /.test(after) ? after.slice(1) : after);
  }, written);
}

import { useTranslations } from 'use-intl';
import { EDITS, FILE_READS, SEARCHES } from './toolFacts.ts';

interface Work {
  name: string;
  action?: string | undefined;
}

const KINDS = [
  ['edits', new Set([...EDITS, 'external_edit', 'external_delete', 'external_move'])],
  ['commands', new Set(['run_command', 'external_execute'])],
  ['previews', new Set(['preview_app', 'preview_file', 'preview_action'])],
  [
    'reads',
    new Set([...FILE_READS, 'read_batch', 'read_document', 'read_artifact', 'external_read']),
  ],
  ['searches', new Set([...SEARCHES, 'external_search', 'external_fetch'])],
] as const;
const ICONS = {
  edits: 'pencil',
  commands: 'terminal',
  previews: 'play',
  reads: 'file',
  searches: 'search',
  others: 'dot',
} as const;
type Kind = keyof typeof ICONS;
const ORDER = Object.keys(ICONS) as Kind[];

const kindOf = (name: string): Kind => KINDS.find(([, names]) => names.has(name))?.[0] ?? 'others';

const tally = <T>(values: readonly T[]) => {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return counts;
};

export function useWorkName() {
  const t = useTranslations('Turn');
  return ({ name, action }: Work) =>
    action && t.has(`action.${action}`)
      ? t(`action.${action}`)
      : t.has(`tool.${name}`)
        ? t(`tool.${name}`)
        : name;
}

export function useWorkSummary() {
  const t = useTranslations('Turn');
  const nameOf = useWorkName();
  return (work: readonly Work[]) => {
    const kinds = tally(work.map((item) => kindOf(item.name)));
    const icon = ICONS[[...kinds].reduce((one, other) => (other[1] > one[1] ? other : one))[0]];
    const previews = kinds.has('previews') && work.some((item) => item.action);
    if (kinds.size === 1 && (previews || kinds.has('others')))
      return {
        icon,
        label: [
          ...(previews ? [t('tool.preview_action')] : []),
          ...[...tally(work.map(nameOf))].map(([action, count]) =>
            t('actionCount', { action, count }),
          ),
        ].join(' · '),
      };
    return {
      icon,
      label: ORDER.flatMap((kind) => {
        const count = kinds.get(kind);
        return count ? [t(kind, { count })] : [];
      }).join(' · '),
    };
  };
}

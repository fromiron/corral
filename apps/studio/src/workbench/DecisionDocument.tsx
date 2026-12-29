import type { MeetingDecisionContent, MeetingDecisionItemMeta } from '@corral/contracts';
import { cn, focusRingOutside, fontWeights } from '@corral/react/components';
import { useTranslations } from 'use-intl';

type Field = Exclude<keyof MeetingDecisionContent, 'goal'>;

const SECTIONS: readonly { title: string; fields: readonly Field[] }[] = [
  { title: 'scope', fields: ['scope'] },
  { title: 'acceptanceCriteria', fields: ['acceptanceCriteria'] },
  { title: 'actions', fields: ['actions'] },
  { title: 'agreements', fields: ['agreements'] },
  { title: 'remainingDissent', fields: ['remainingDissent'] },
  { title: 'risks', fields: ['risks'] },
  { title: 'evidence', fields: ['evidence'] },
  { title: 'excluded', fields: ['excludedScope', 'rejectedAlternatives'] },
];

export function DecisionDocument({
  content,
  items = [],
  focusItem,
  lineRef,
}: {
  content: MeetingDecisionContent;
  items?: readonly MeetingDecisionItemMeta[];
  focusItem?: string | undefined;
  lineRef?: ((node: HTMLLIElement | null) => void) | undefined;
}) {
  const t = useTranslations('MeetingsDecisions');
  const focused = focusItem ? items.find((item) => item.itemId === focusItem) : undefined;
  return (
    <div data-decision-document className="flex min-w-0 flex-col gap-3">
      {SECTIONS.map(({ title, fields }) => {
        const lines = fields.flatMap((field) =>
          (content[field] ?? []).map((text, index) => ({
            text,
            key: `${field}:${index}`,
            here: focused?.field === field && focused.index === index,
          })),
        );
        return lines.length ? (
          <section key={title} className="grid min-w-0 gap-1">
            <h3
              className="text-caption text-muted-foreground"
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              {t(title)}
            </h3>
            <ul className="list-outside list-disc pl-5 marker:text-muted-foreground">
              {lines.map(({ text, key, here }) => (
                <li
                  key={key}
                  ref={here ? lineRef : undefined}
                  tabIndex={here ? -1 : undefined}
                  aria-current={here ? 'true' : undefined}
                  className={cn(
                    'wrap-anywhere',
                    here && ['rounded-sm bg-active', focusRingOutside],
                  )}
                >
                  {text}
                </li>
              ))}
            </ul>
          </section>
        ) : null;
      })}
    </div>
  );
}

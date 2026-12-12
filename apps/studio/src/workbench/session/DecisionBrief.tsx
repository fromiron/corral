import { decisionSections } from '@corral/core';
import { fontWeights, MessageBody } from '@corral/react/components';
import { useTranslations } from 'use-intl';

export function DecisionBrief({ text }: { text: string }) {
  const t = useTranslations('MeetingsDecisions');
  const handoff = useTranslations('MeetingsHandoff');
  const brief = decisionSections(text);
  if (!brief) return <MessageBody text={text} copy={false} />;
  const primary = brief.sections.filter((section) => section.field === 'acceptanceCriteria');
  const extra = brief.sections.filter((section) => section.field !== 'acceptanceCriteria');
  const keyed = (lines: string[]) => lines.map((line, i) => ({ line, key: `${i}:${line}` }));
  const rows = (sections: typeof brief.sections) =>
    sections.map(({ field, lines }) => (
      <div key={field} className="grid min-w-0 gap-1">
        <p className="text-caption text-muted-foreground">
          {field === 'rejectedAlternatives' ? handoff('rejected') : t(field)}
        </p>
        <ul className="grid list-disc gap-1 pl-5">
          {keyed(lines).map(({ line, key }) => (
            <li key={key} className="wrap-anywhere">
              {line}
            </li>
          ))}
        </ul>
      </div>
    ));
  return (
    <div data-testid="decision-brief" className="grid min-w-0 gap-3 text-body">
      <p className="wrap-anywhere" style={{ fontVariationSettings: fontWeights.semibold }}>
        {brief.goal}
      </p>
      {rows(primary)}
      {extra.length ? (
        <details>
          <summary className="cursor-pointer rounded-sm text-caption text-muted-foreground">
            {handoff('details')}
          </summary>
          <div className="mt-3 grid gap-3">{rows(extra)}</div>
        </details>
      ) : null}
    </div>
  );
}

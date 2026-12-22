import {
  type MeetingAnswerSource,
  type MeetingParticipant,
  type MeetingView,
  reviewWithoutAdditions,
} from '@corral/contracts';
import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogTitle,
  fontWeights,
  formatClock,
  SafeMarkdown,
  TabItem,
  TabPanel,
  Tabs,
  TabsList,
  Tooltip,
  tabStripItem,
  tabStripList,
} from '@corral/react/components';
import { Columns3, Rows3 } from '@corral/react/icons';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { CHOSEN_BUTTON_ROW } from '../../workbench/chosenRow.ts';
import { useMeetingModelLabel } from '../../workbench/MeetingParticipants.tsx';
import { canReadStage, collaborationRounds } from '../../workbench/meetingActivity.ts';
import { useRemembered } from '../Workbench.tsx';

function revealStage(list: Element | null | undefined) {
  if (list && list.scrollWidth > list.clientWidth)
    list
      .querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

function keepStageVisible(toolbar: HTMLDivElement | null) {
  const list = toolbar?.querySelector('[role="tablist"]');
  if (!list || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => revealStage(list));
  observer.observe(list);
  return () => observer.disconnect();
}

export interface Reading {
  roundId: string;
  source?: MeetingAnswerSource;
  opener: Element | null;
  pending: boolean;
}

function CitedAnswer({ original, quote, raw }: { original: string; quote: string; raw: boolean }) {
  const text = original.normalize('NFC');
  const literal = quote
    .normalize('NFC')
    .replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')
    .replace(/\s+/gu, '\\s+');
  const match = new RegExp(literal, 'u').exec(text);
  if (!raw)
    return (
      <SafeMarkdown
        text={text}
        size="chat"
        proseOnly
        highlight={match ? { start: match.index, end: match.index + match[0].length } : undefined}
      />
    );
  return (
    <p className="whitespace-pre-wrap wrap-anywhere text-body">
      {match ? (
        <>
          {text.slice(0, match.index)}
          <mark
            tabIndex={-1}
            className="bg-selected text-foreground underline decoration-2 underline-offset-4"
          >
            {match[0]}
          </mark>
          {text.slice(match.index + match[0].length)}
        </>
      ) : (
        original
      )}
    </p>
  );
}

type Round = MeetingView['rounds'][number];
type Answer = Round['answers'][number];

function SourceText({
  answer,
  kind,
  name,
  quote,
  raw,
  showAnalysis,
}: {
  answer: Answer;
  kind: Round['kind'];
  name: string;
  quote?: string | undefined;
  raw: boolean;
  showAnalysis?: (() => void) | undefined;
}) {
  const t = useTranslations('Meetings');
  const tb = useTranslations('MeetingBoard');
  if (answer.status !== 'answered' || !answer.text) {
    return (
      <p className="text-body text-warning">
        {answer.status === 'answered' ? t('answerNotKept') : t(`status.${answer.status}`)}
      </p>
    );
  }
  if (reviewWithoutAdditions(kind, answer.text)) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Tooltip content={answer.text}>
          <span className="text-body text-muted-foreground">{tb('noAddition')}</span>
        </Tooltip>
        {showAnalysis ? (
          <Button
            variant="tertiary"
            aria-label={tb('readAnalysisBy', { name })}
            onClick={showAnalysis}
          >
            {tb('readAnalysis')}
          </Button>
        ) : null}
      </div>
    );
  }
  return quote ? (
    <CitedAnswer original={answer.text} quote={quote} raw={raw} />
  ) : (
    <SafeMarkdown text={answer.text} size="chat" proseOnly />
  );
}

function Duration({ answer }: { answer: Answer }) {
  if (!answer.startedAt || !answer.endedAt) return null;
  return (
    <span className="ms-auto text-caption tabular-nums text-muted-foreground">
      {formatClock(Date.parse(answer.endedAt) - Date.parse(answer.startedAt))}
    </span>
  );
}

const orientations = [
  { value: 'columns', label: 'columnSources', Icon: Columns3 },
  { value: 'stack', label: 'stackSources', Icon: Rows3 },
] as const;
type Layout = (typeof orientations)[number]['value'];

function SourceArticle({
  person: p,
  model,
  stages,
  source,
  layout,
  analysis,
  showAnalysis,
}: {
  person: MeetingParticipant;
  model: string | null;
  stages: Round[];
  source?: MeetingAnswerSource | undefined;
  layout: Layout;
  analysis?: Round | undefined;
  showAnalysis: (id: string) => void;
}) {
  const tb = useTranslations('MeetingBoard');
  const [raw, setRaw] = useState(false);
  const paired = stages.length === 2;
  const entries = stages.flatMap((stage) => {
    const answer = stage.answers.find((a) => a.participantId === p.participantId);
    return answer ? [{ stage, answer }] : [];
  });

  const cited =
    source?.participantId === p.participantId && stages.some((r) => r.roundId === source.roundId);
  const firstAnswer = entries[0]?.answer;
  if (!firstAnswer) return null;
  const original = analysis?.answers.find((a) => a.participantId === p.participantId);
  return (
    <article
      aria-label={p.name}
      data-citation={cited || undefined}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border p-3 @min-[42rem]/sources:p-4"
    >
      <header className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h3
          data-analysis-author={
            stages.some((stage) => stage.kind === 'all') ? p.participantId : undefined
          }
          tabIndex={-1}
          className="wrap-anywhere text-body"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {p.name}
        </h3>
        {cited ? (
          <Button variant="tertiary" onClick={() => setRaw(!raw)}>
            {tb(raw ? 'formattedSource' : 'rawSource')}
          </Button>
        ) : null}
        {!paired ? <Duration answer={firstAnswer} /> : null}
        {model ? (
          <span className="w-full wrap-anywhere text-caption text-muted-foreground">{model}</span>
        ) : null}
      </header>
      <div
        className={cn(
          'grid min-w-0 grid-cols-1 gap-4',
          paired && layout === 'columns' && '@min-[42rem]/sources:grid-cols-2',
        )}
      >
        {entries.map(({ stage, answer }) => (
          <div key={stage.roundId} className="flex min-w-0 flex-col gap-2">
            {paired ? (
              <div className="flex items-center gap-2 border-t border-border pt-3">
                <h4 className="text-caption text-muted-foreground">
                  {tb(stage.kind === 'all' ? 'analysisLabel' : 'reviewLabel')}
                </h4>
                <Duration answer={answer} />
              </div>
            ) : null}
            <SourceText
              answer={answer}
              kind={stage.kind}
              name={p.name}
              raw={raw}
              quote={cited && source.roundId === stage.roundId ? source.quote : undefined}
              showAnalysis={
                !paired && original?.status === 'answered' && original.text
                  ? () => showAnalysis(p.participantId)
                  : undefined
              }
            />
          </div>
        ))}
      </div>
    </article>
  );
}

export function CollaborationSources({
  view,
  reading,
  close,
  showConclusion,
}: {
  view: MeetingView;
  reading: Reading;
  close: () => void;
  showConclusion: (id: string) => void;
}) {
  const tb = useTranslations('MeetingBoard');
  const content = useRef<HTMLDivElement>(null);
  const first = view.rounds.find((round) => round.roundId === reading.roundId);
  const label = useMeetingModelLabel(first?.mode);
  const [active, setActive] = useState<string>(first?.kind ?? 'all');
  const [layout, setLayout] = useRemembered<Layout>('corral:meeting-source-layout:v1', 'columns');
  const [single, setSingle] = useState(Boolean(reading.source));
  const [person, choose] = useState(reading.source?.participantId);
  if (!first || !canReadStage(first)) return null;
  const rounds = collaborationRounds(view, first);
  const available = rounds.filter(canReadStage);
  const analysis = available.find((round) => round.kind === 'all');
  const review = available.find((round) => round.kind === 'review');
  const final = rounds.find((round) => round.kind === 'synthesis');
  const done =
    final && !final.active && !final.stoppedAt && final.answers[0]?.status === 'answered';
  const pending = rounds.some((round) => round.active);
  const people = view.config.participants.filter((p) =>
    available.some((r) => r.answers.some((a) => a.participantId === p.participantId)),
  );
  const selected = person ?? people[0]?.participantId;
  const shown = single ? people.filter((p) => p.participantId === selected) : people;
  const sections: { id: string; label: string; stages: Round[] }[] = available.map((r) => ({
    id: r.kind,
    label: tb(r.kind === 'all' ? 'analysisLabel' : 'reviewLabel'),
    stages: [r],
  }));
  if (analysis && review)
    sections.push({
      id: 'both',
      label: tb('compareStages'),
      stages: [analysis, review],
    });
  function select(id: string) {
    setActive(id);
    requestAnimationFrame(() => revealStage(content.current?.querySelector('[role="tablist"]')));
  }
  function showAnalysis(participantId: string) {
    choose(participantId);
    select('all');
    requestAnimationFrame(() => {
      const author = content.current?.querySelector<HTMLElement>(
        `[data-analysis-author="${CSS.escape(participantId)}"]`,
      );
      author?.focus({ preventScroll: true });
      author?.scrollIntoView?.({ block: 'start' });
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        ref={content}
        size="xl"
        className="flex h-[min(86dvh,54rem)] min-w-0 max-w-[78rem] flex-col gap-2 sm:gap-3 overflow-hidden"
        initialFocus={() => {
          const citation =
            content.current?.querySelector<HTMLElement>('[data-citation] mark') ??
            content.current?.querySelector<HTMLElement>('[data-citation] button');
          if (citation) requestAnimationFrame(() => citation.scrollIntoView?.({ block: 'center' }));
          return (
            citation ??
            content.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
            true
          );
        }}
        finalFocus={() =>
          reading.opener instanceof HTMLElement && reading.opener.isConnected
            ? reading.opener
            : true
        }
      >
        <div className="flex min-h-7 min-w-0 flex-wrap items-center justify-between gap-1 pe-8">
          <DialogTitle>{tb('openSources')}</DialogTitle>
          {done ? (
            <Button variant="tertiary" onClick={() => showConclusion(final.roundId)}>
              {tb('goToConclusion')}
            </Button>
          ) : null}
        </div>
        {pending || !done || reading.pending ? (
          <div role="status" className="text-caption text-muted-foreground">
            {pending ? tb('draftWarning') : done ? tb('finalArrived') : tb('stoppedWarning')}
          </div>
        ) : null}
        <Tabs
          value={active}
          onValueChange={select}
          className="@container/sources flex min-h-0 flex-1 flex-col gap-2 sm:gap-3"
        >
          <div
            ref={keepStageVisible}
            className="flex min-w-0 flex-wrap items-center justify-between gap-2"
          >
            <TabsList aria-label={tb('openSources')} className={tabStripList}>
              {sections.map((section) => (
                <TabItem
                  key={section.id}
                  value={section.id}
                  label={section.label}
                  className={tabStripItem}
                />
              ))}
            </TabsList>
            <div className="flex items-center gap-3">
              <fieldset className="flex items-center gap-0.5">
                <legend className="sr-only">{tb('readerMode')}</legend>
                {(['allReaders', 'oneReader'] as const).map((mode) => {
                  const one = mode === 'oneReader';
                  return (
                    <Button
                      key={mode}
                      aria-pressed={single === one}
                      variant={single === one ? 'secondary' : 'ghost'}
                      onClick={() => setSingle(one)}
                    >
                      {tb(mode)}
                    </Button>
                  );
                })}
              </fieldset>
              {!single || active === 'both' ? (
                <fieldset className="hidden items-center gap-0.5 border-s border-border ps-3 @min-[42rem]/sources:flex">
                  <legend className="sr-only">{tb('deck.layout')}</legend>
                  {orientations.map(({ value, label: tip, Icon }) => (
                    <Tooltip key={value} content={tb(tip)}>
                      <Button
                        size="icon"
                        variant={layout === value ? 'secondary' : 'ghost'}
                        aria-pressed={layout === value}
                        aria-label={tb(tip)}
                        onClick={() => setLayout(value)}
                      >
                        <Icon />
                      </Button>
                    </Tooltip>
                  ))}
                </fieldset>
              ) : null}
            </div>
          </div>
          {single ? (
            <fieldset className="-m-1 flex max-h-20 min-w-0 shrink-0 scroll-py-1 flex-wrap gap-1 overflow-y-auto p-1">
              <legend className="sr-only">{tb('chooseReader')}</legend>
              {people.map((p) => {
                const model = label(p, p.name, true);
                return (
                  <Button
                    key={p.participantId}
                    variant="ghost"
                    aria-pressed={p.participantId === selected}
                    className={cn(
                      'max-w-[min(100%,20rem)] shrink-0',
                      p.participantId === selected && CHOSEN_BUTTON_ROW,
                    )}
                    aria-label={model ? `${p.name} · ${model}` : p.name}
                    onClick={() => choose(p.participantId)}
                  >
                    <span className="shrink-0 max-w-full truncate">{p.name}</span>
                    <span className="hidden truncate text-muted-foreground sm:block sm:empty:hidden">
                      {model}
                    </span>
                  </Button>
                );
              })}
            </fieldset>
          ) : null}
          {sections.map(({ id, stages }) => {
            const paired = stages.length === 2;
            const columns =
              layout === 'columns'
                ? paired || shown.length === 2 || shown.length === 4
                  ? 2
                  : Math.min(shown.length, 3)
                : 1;
            return (
              <TabPanel
                key={JSON.stringify([id, single ? selected : null])}
                value={id}
                className="-m-1 min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
              >
                <div
                  className={cn(
                    'mx-auto grid min-w-0 grid-cols-1 gap-3',
                    columns === 1 && 'max-w-[52rem]',
                    !paired && columns >= 2 && '@min-[42rem]/sources:grid-cols-2',
                    !paired && columns === 3 && '@min-[62rem]/sources:grid-cols-3',
                  )}
                >
                  {shown.map((person) => (
                    <SourceArticle
                      key={person.participantId}
                      person={person}
                      model={label(person, person.name)}
                      stages={stages}
                      source={reading.source}
                      layout={layout}
                      analysis={analysis}
                      showAnalysis={showAnalysis}
                    />
                  ))}
                </div>
              </TabPanel>
            );
          })}
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

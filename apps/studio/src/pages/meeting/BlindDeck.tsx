import type { MeetingAnswerView, MeetingBotFace } from '@corral/contracts';
import {
  AgentIdentity,
  type AgentStatus,
  AgentStatusLabel,
  Button,
  fontWeights,
  SizeScope,
  Tooltip,
} from '@corral/react/components';
import { Columns3, EyeOff, Lock, Rows3 } from '@corral/react/icons';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { Elapsed } from '../../workbench/Elapsed.tsx';
import { FAILED_ANSWER } from '../../workbench/session/composer/meeting.tsx';
import { useRemembered } from '../Workbench.tsx';

const SEALED_GLYPH: Record<string, AgentStatus> = { running: 'running', waiting: 'queued' };
const LAYOUTS = [
  { value: 'columns', Icon: Columns3 },
  { value: 'stack', Icon: Rows3 },
] as const;
type Layout = (typeof LAYOUTS)[number]['value'];

export function BlindDeck({
  answers,
  sealed,
  nameOf,
  faceOf,
  children,
}: {
  answers: readonly MeetingAnswerView[];
  sealed: boolean;
  nameOf(participantId: string): string;
  faceOf(participantId: string): MeetingBotFace | undefined;
  children(answer: MeetingAnswerView): ReactNode;
}) {
  const t = useTranslations('MeetingBoard');
  const tm = useTranslations('Meetings');
  const [layout, setLayout] = useRemembered<Layout>('corral:meeting-blind-layout:v1', 'columns');
  const title = sealed ? t('deck.sealed') : t('deck.revealed', { count: answers.length });
  return (
    <section
      data-blind-deck={sealed ? 'sealed' : 'revealed'}
      data-columns={answers.length < 2 ? 1 : answers.length % 2 === 0 && answers.length < 6 ? 2 : 3}
      data-layout={layout}
      aria-label={title}
      className="blind-deck chat-turn min-w-0 rounded-xl border border-border/60"
    >
      <header className="flex min-h-10 min-w-0 items-center gap-2 border-b border-border/60 py-1 ps-3 pe-1.5">
        <EyeOff aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <h3
          className="min-w-0 flex-1 truncate text-caption text-muted-foreground"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {title}
        </h3>
        {sealed ? null : (
          <SizeScope size="compact">
            <fieldset className="blind-deck-layout shrink-0 gap-0.5">
              <legend className="sr-only">{t('deck.layout')}</legend>
              {LAYOUTS.map(({ value, Icon }) => (
                <Tooltip key={value} content={t(`deck.${value}`)}>
                  <Button
                    variant={layout === value ? 'secondary' : 'ghost'}
                    size="icon"
                    aria-label={t(`deck.${value}`)}
                    aria-pressed={layout === value}
                    onClick={() => setLayout(value)}
                  >
                    <Icon />
                  </Button>
                </Tooltip>
              ))}
            </fieldset>
          </SizeScope>
        )}
      </header>
      <div className="blind-deck-answers">
        {answers.map((answer) => (
          <div key={answer.participantId} className="min-w-0">
            {sealed ? (
              <div data-blind-sealed={answer.participantId} className="p-3">
                <AgentIdentity
                  name={nameOf(answer.participantId)}
                  face={faceOf(answer.participantId)}
                  pose={answer.status === 'running' ? 'running' : undefined}
                  avatarSize={faceOf(answer.participantId) ? 28 : 20}
                  trailing={
                    answer.status === 'answered' ? (
                      <span className="inline-flex shrink-0 items-center gap-1.5 text-caption text-muted-foreground">
                        <Lock aria-hidden="true" className="size-3" />
                        {t('deck.sealedAnswer')}
                      </span>
                    ) : (
                      <>
                        <AgentStatusLabel
                          status={
                            FAILED_ANSWER.has(answer.status)
                              ? 'failed'
                              : (SEALED_GLYPH[answer.status] ?? 'stopped')
                          }
                          label={tm(`status.${answer.status}`)}
                        />
                        {answer.status === 'running' ? <Elapsed since={answer.startedAt} /> : null}
                      </>
                    )
                  }
                />
              </div>
            ) : (
              children(answer)
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

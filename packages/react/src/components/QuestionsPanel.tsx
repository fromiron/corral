import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { useAgentName } from '../run/advisor.ts';
import { useRunDisplay } from '../run/display.tsx';
import type { RunSessionStore } from '../run/session.ts';
import { Button, fontWeights } from './index.ts';
import { linkClass } from './interactive.ts';
import { SafeMarkdown } from './SafeMarkdown.tsx';
import { StatusBadge } from './StatusBadge.tsx';

/**
 * Questions between agents: who asked whom, the answer, and the evidence.
 * Each question links to the responder's own execution, a new task created to answer it.
 */
export function QuestionsPanel({
  session,
  onOpenArtifact,
}: {
  session: RunSessionStore;
  onOpenArtifact: (artifactVersionId: string) => void;
}) {
  const t = useTranslations('Questions');
  const headingId = useId();
  const projection = useRunDisplay(session, (s) => s.projection);
  const snapshot = useStore(session, (s) => s.snapshot);
  const labelOf = useAgentName(snapshot);
  if (!projection) return null;
  const questions = Object.values(projection.questions);
  if (questions.length === 0) return null;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h3
        id={headingId}
        className="text-caption"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {t('heading')}
      </h3>
      <ul className="flex flex-col gap-2">
        {questions.map((question) => {
          const asker = projection.executions[question.senderExecutionId];
          const asked = projection.executions[question.targetExecutionId];
          const target = asked ? labelOf(asked.purpose, asked.name) : question.targetExecutionId;
          const about = question.artifactRefs;
          const evidence = question.answer?.evidenceRefs ?? [];
          const responderId = question.answer?.responderExecutionId ?? asked?.executionId;
          const versions = (ids: string[]) =>
            ids.map((id) => (
              <Button
                key={id}
                type="button"
                onClick={() => onOpenArtifact(id)}
                variant="ghost"
                className="font-mono"
              >
                {id}
              </Button>
            ));
          return (
            <li
              key={question.questionId}
              data-testid={`question-${question.questionId}`}
              className="flex flex-col gap-2 border-b border-border py-3 text-caption last:border-0"
            >
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={`#execution-${question.senderExecutionId}`}
                  className={linkClass}
                  style={{ fontVariationSettings: fontWeights.semibold }}
                >
                  {asker ? labelOf(asker.purpose, asker.name) : question.senderExecutionId}
                </a>
                <span aria-hidden="true">→</span>
                {responderId ? (
                  <a
                    href={`#execution-${responderId}`}
                    className={linkClass}
                    style={{ fontVariationSettings: fontWeights.semibold }}
                  >
                    {target}
                  </a>
                ) : (
                  <span style={{ fontVariationSettings: fontWeights.semibold }}>{target}</span>
                )}
                <StatusBadge
                  status={question.status}
                  {...(asked?.purpose === 'advisor' &&
                  (question.status === 'open' || question.status === 'answered')
                    ? { label: t(`consultation.${question.status}`) }
                    : {})}
                />
              </div>
              <p className="whitespace-pre-wrap">{question.body}</p>
              {about.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
                  {t('about')} {versions(about)}
                </div>
              ) : null}
              {question.answer ? (
                <div className="border-l border-border pl-3">
                  <SafeMarkdown text={question.answer.body} />
                  {evidence.length > 0 ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1 text-muted-foreground">
                      {t('evidence')} {versions(evidence)}
                    </div>
                  ) : null}
                </div>
              ) : question.status === 'open' ? (
                <p className="text-muted-foreground">
                  {projection.status === 'paused' || projection.status === 'pausing'
                    ? t('paused')
                    : t('waiting', { deadline: question.deadline })}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

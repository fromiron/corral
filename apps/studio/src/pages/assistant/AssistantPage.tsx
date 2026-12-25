import { ASSISTANT_PROJECT_ID, type WorkspaceStatus } from '@corral/contracts';
import type { WorkSession } from '@corral/core';
import {
  BotFigure,
  Button,
  cn,
  focusRingInset,
  fontWeights,
  useSize,
} from '@corral/react/components';
import { MessageCircle } from '@corral/react/icons';
import { Link } from '@tanstack/react-router';
import { type ReactNode, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../../services.tsx';
import { AssistantSetup } from '../../workbench/AssistantSettings.tsx';
import { useAssistant, useWorkspaceStatus } from '../../workbench/assistant.ts';
import { useExternalAgents } from '../../workbench/automation.ts';
import { FirstRequest } from '../../workbench/FirstRequestCard.tsx';
import { useFirstExternalChoice } from '../../workbench/meetingModels.tsx';
import { sessionRunMode } from '../../workbench/modelChoice.ts';
import { useSettingsNavigation } from '../../workbench/navigation.ts';
import type { Read } from '../../workbench/reading.ts';
import { useModelProfiles } from '../../workbench/useModels.ts';
import { useSessionAge, useShortAge } from '../../workbench/useSessionAge.ts';
import { statusRows, WorkStatus } from '../../workbench/WorkStatus.tsx';
import { readWorkspaceAgain } from '../../workbench/workspaceEvents.ts';
import { useWorkspaceReading } from '../../workbench/workspaceReading.ts';

const TALKS = 5;

export function AssistantPage() {
  const t = useTranslations('Assistant');
  const size = useSize();
  const { mode, live, repository } = useServices();
  const navigation = useSettingsNavigation();
  const profiles = useModelProfiles();
  const { state, profile, face, reload } = useAssistant();
  const status = useWorkspaceStatus();
  const talks = useWorkspaceReading(['assistant-talks'], 0, () =>
    repository.listSessions(ASSISTANT_PROJECT_ID),
  );
  const first = state === 'ready' && !profile;
  const agents = useExternalAgents().value?.agents ?? [];
  const external = useFirstExternalChoice(agents);
  const usable =
    sessionRunMode(mode, live) === 'mock' ||
    Boolean(external || profiles?.some((entry) => entry.available));
  const past = (talks.value ?? [])
    .filter((talk) => !talk.archivedAt)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const quiet = status.value && !statusRows(status.value).length;
  const statusShown = !(first && (quiet || status.state === 'loading'));
  return (
    <main
      id="studio-main"
      tabIndex={-1}
      className="flex h-full min-h-0 flex-col overflow-y-auto px-4 py-10 focus-visible:-outline-offset-2 sm:px-6"
    >
      {first && usable && !navigation.overlay ? <AssistantSetup /> : null}
      <div
        className={cn(
          'mx-auto flex w-full min-w-0 max-w-2xl flex-col gap-8',
          first && !statusShown && !past.length && 'my-auto pb-[10dvh]',
        )}
      >
        <section aria-labelledby="assistant-heading" className="flex min-w-0 flex-col gap-5">
          <div className="flex flex-col items-center gap-3 text-center">
            <BotFigure face={face} size={first ? 144 : 88} />
            <h2
              id="assistant-heading"
              className={cn(size.type.display, 'm-0 text-balance text-foreground')}
              style={{ fontVariationSettings: fontWeights.bold }}
            >
              {first ? t('greeting', { name: t('defaultName') }) : t('heading')}
            </h2>
            {state === 'failed' ? (
              <div role="alert" className="flex flex-wrap items-center justify-center gap-2">
                <span className="text-body text-destructive">{t('unreadable')}</span>
                <Button variant="tertiary" size="compact" onClick={() => void reload()}>
                  {t('again')}
                </Button>
              </div>
            ) : null}
          </div>
          <FirstRequest
            projectId={ASSISTANT_PROJECT_ID}
            profiles={profiles}
            binding={null}
            focus={!navigation.overlay}
            assistant={{ first, model: profile?.model }}
          />
        </section>
        {statusShown ? (
          <Section title={t('status')}>
            <Status read={status} />
          </Section>
        ) : null}
        {past.length ? (
          <Section title={t('past')}>
            <Talks talks={past} />
          </Section>
        ) : null}
      </div>
    </main>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <h3 id={id} className="m-0 px-1 text-caption text-muted-foreground">
        {title}
      </h3>
      {children}
    </section>
  );
}

function Status({ read }: { read: Read<WorkspaceStatus> }) {
  const t = useTranslations('Assistant');
  const ago = useSessionAge();
  const status = read.value;
  return (
    <>
      {status && statusRows(status).length ? (
        <WorkStatus status={status} />
      ) : status ? (
        <p className="m-0 px-1 text-body text-foreground">{t('nothing')}</p>
      ) : null}
      {read.state === 'failed' ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-1 text-caption">
          <span className="text-destructive">{t('statusFailed')}</span>
          {status ? (
            <span className="text-muted-foreground">
              {t('readAt', { when: ago(status.readAt) })}
            </span>
          ) : null}
          <Button variant="tertiary" size="compact" onClick={readWorkspaceAgain}>
            {t('again')}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function Talks({ talks }: { talks: readonly WorkSession[] }) {
  const t = useTranslations('Assistant');
  const age = useShortAge();
  const [whole, setWhole] = useState(false);
  const shown = whole ? talks : talks.slice(0, TALKS);
  return (
    <>
      <ul className="m-0 flex list-none flex-col p-0">
        {shown.map((talk) => (
          <li key={talk.sessionId}>
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: talk.sessionId }}
              className={cn(
                'flex min-w-0 items-center gap-3 rounded-lg px-2 py-2 text-body transition-colors hover:bg-hover motion-reduce:transition-none',
                focusRingInset,
              )}
            >
              <MessageCircle aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{talk.title}</span>
              <time
                dateTime={talk.updatedAt}
                className="shrink-0 text-caption text-muted-foreground tabular-nums"
              >
                {age(talk.updatedAt)}
              </time>
            </Link>
          </li>
        ))}
      </ul>
      {talks.length > shown.length ? (
        <Button
          variant="ghost"
          size="compact"
          className="self-center text-muted-foreground"
          onClick={() => setWhole(true)}
        >
          {t('more', { count: talks.length - shown.length })}
        </Button>
      ) : null}
    </>
  );
}

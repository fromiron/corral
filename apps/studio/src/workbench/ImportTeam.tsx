import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Input,
} from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { BotSummary, EditorDialog, Labelled, problemOf, useSaving } from './MeetingBotEditor.tsx';
import { newTeamId, useMeetingBots } from './meetingBots.ts';
import { arrivingTeam, type TeamFile } from './teamFile.ts';

export function ImportTeamDialog({ file, onClose }: { file: TeamFile; onClose: () => void }) {
  const t = useTranslations('MeetingBots');
  const { client, reload, bots, teams } = useMeetingBots();
  const [teamId] = useState(newTeamId);
  const [arriving] = useState(() => arrivingTeam(file, { bots, teams }));
  const [name, setName] = useState(arriving.name);
  const { busy, problem, act } = useSaving(reload, onClose);
  const save = async () =>
    client?.saveTeam(teamId, {
      expectedRevision: 0,
      draft: { name: name.trim(), botIds: arriving.members.map((member) => member.botId) },
      newBots: arriving.members.flatMap(({ known, botId, draft }) =>
        known ? [] : [{ botId, draft }],
      ),
    });
  return (
    <EditorDialog
      title={t('importTeam')}
      busy={busy}
      dirty={name.trim() !== arriving.name}
      ready={Boolean(client && name.trim())}
      problem={problem}
      onReload={() => void reload()}
      onSubmit={() => void act(save, problemOf)}
      onClose={onClose}
    >
      <Labelled label={t('teamName')}>
        <Input
          value={name}
          maxLength={60}
          required
          onChange={(event) => setName(event.target.value)}
        />
      </Labelled>
      <Accordion aria-label={t('bots')} className="w-full">
        {arriving.members.map(({ known, botId, draft }) => (
          <AccordionItem key={botId} value={botId}>
            <AccordionTrigger>
              <span className="flex min-w-0 items-center gap-3">
                <BotSummary bot={draft} />
                {known ? null : (
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {t('savedAsNew')}
                  </span>
                )}
              </span>
            </AccordionTrigger>
            <AccordionContent>
              <dl className="grid gap-3">
                {(
                  [
                    ['prompt', draft.prompt],
                    ['aliases', draft.aliases?.join(', ')],
                  ] as const
                ).map(([part, text]) =>
                  text ? (
                    <div key={part} className="grid gap-0.5">
                      <dt className="text-caption text-muted-foreground">{t(part)}</dt>
                      <dd className="whitespace-pre-wrap break-words">{text}</dd>
                    </div>
                  ) : null,
                )}
              </dl>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </EditorDialog>
  );
}

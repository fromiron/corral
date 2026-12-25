import { BotFaces, Button, fontWeights } from '@corral/react/components';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'use-intl';
import { ImportTeamDialog } from '../../workbench/ImportTeam.tsx';
import { LibraryGroup, LibraryTile } from '../../workbench/LibrarySplit.tsx';
import { BotEditor, BotSummary, TeamEditor } from '../../workbench/MeetingBotEditor.tsx';
import {
  type BotCard,
  facesOf,
  type TeamCard,
  useMeetingBots,
} from '../../workbench/meetingBots.ts';
import { readTeamFile, type TeamFile } from '../../workbench/teamFile.ts';

type Editing =
  | { kind: 'bot'; bot?: BotCard }
  | { kind: 'team'; team?: TeamCard }
  | { kind: 'import'; file: TeamFile }
  | null;

export function LibraryBots({ toolbar }: { toolbar: HTMLElement | null }) {
  const t = useTranslations('MeetingBots');
  const { state, reload, bots, teams, membersOf } = useMeetingBots();
  const [editing, setEditing] = useState<Editing>(null);
  const [unreadable, setUnreadable] = useState<string | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const take = async (chosen: File | undefined) => {
    if (!chosen) return;
    const file = await readTeamFile(chosen);
    setUnreadable(file ? null : chosen.name);
    if (file) setEditing({ kind: 'import', file });
  };
  const shelves = [
    ['mine', bots.filter((bot) => bot.revision)],
    ['starters', bots.filter((bot) => !bot.revision)],
  ] as const;
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {toolbar
        ? createPortal(
            <>
              <input
                ref={files}
                type="file"
                hidden
                accept=".json,application/json"
                aria-label={t('importTeam')}
                onChange={(event) => {
                  void take(event.target.files?.[0]);
                  event.target.value = '';
                }}
              />
              <Button
                variant="tertiary"
                size="compact"
                disabled={state !== 'ready'}
                onClick={() => files.current?.click()}
              >
                {t('importTeam')}
              </Button>
              <Button
                variant="tertiary"
                size="compact"
                onClick={() => setEditing({ kind: 'team' })}
              >
                {t('newTeam')}
              </Button>
              <Button size="compact" onClick={() => setEditing({ kind: 'bot' })}>
                {t('newBot')}
              </Button>
            </>,
            toolbar,
          )
        : null}
      {state === 'failed' ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-body text-destructive">
          <span>{t('loadFailed')}</span>
          <Button variant="tertiary" size="compact" onClick={() => void reload()}>
            {t('retry')}
          </Button>
        </div>
      ) : null}
      {unreadable ? (
        <p role="alert" className="break-words text-body text-destructive">
          {t('notTeamFile', { name: unreadable })}
        </p>
      ) : null}
      {teams.length ? (
        <LibraryGroup title={t('teams')} count={teams.length}>
          {teams.map((team) => {
            const members = membersOf(team);
            return (
              <LibraryTile
                key={team.teamId}
                className="pet-greets"
                onClick={() => setEditing({ kind: 'team', team })}
              >
                <span className="grid min-w-0 flex-1 gap-3">
                  <BotFaces people={facesOf(members)} size={32} />
                  <span className="grid min-w-0 gap-0.5">
                    <span
                      className="truncate text-body"
                      style={{ fontVariationSettings: fontWeights.semibold }}
                    >
                      {team.name}
                    </span>
                    <span className="truncate text-caption text-muted-foreground">
                      {members.map((bot) => bot.name).join(', ')}
                    </span>
                  </span>
                </span>
              </LibraryTile>
            );
          })}
        </LibraryGroup>
      ) : null}
      {shelves.map(([shelf, held]) =>
        held.length ? (
          <LibraryGroup key={shelf} title={t(shelf)} count={held.length} columns="wide">
            {held.map((bot) => (
              <LibraryTile
                key={bot.botId}
                className="pet-greets"
                onClick={() => setEditing({ kind: 'bot', bot })}
              >
                <BotSummary bot={bot} size={40} />
              </LibraryTile>
            ))}
          </LibraryGroup>
        ) : null,
      )}
      {editing?.kind === 'bot' ? (
        <BotEditor bot={editing.bot} onClose={() => setEditing(null)} />
      ) : editing?.kind === 'team' ? (
        <TeamEditor team={editing.team} onClose={() => setEditing(null)} />
      ) : editing?.kind === 'import' ? (
        <ImportTeamDialog file={editing.file} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

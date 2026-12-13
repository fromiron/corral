import type { ExperienceCandidate } from '@corral/contracts';
import { Button, fontWeights } from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { failureText } from './automation.ts';
import { useHarnessProposal } from './HarnessProposalDialog.tsx';
import { useReading } from './reading.ts';

export function ProjectExperience({ projectId }: { projectId: string }) {
  const { automation, workspaces } = useServices();
  const t = useTranslations('Experience');
  const [version, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const candidates = useReading(
    `experience:${projectId}`,
    String(version),
    () => automation?.listExperienceCandidates(projectId, true) ?? Promise.resolve([]),
  );
  const proposal = useHarnessProposal();
  const toggle = async (candidate: ExperienceCandidate) => {
    if (!automation) return;
    setBusy(true);
    setError('');
    try {
      if (candidate.dismissed)
        await automation.restoreExperienceCandidate(projectId, candidate.candidateId);
      else await automation.dismissExperienceCandidate(projectId, candidate.candidateId);
      refresh((n) => n + 1);
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  const propose = (candidate: ExperienceCandidate) =>
    proposal.begin(async () => {
      const sessions = new Map<string, string>();
      for (const e of candidate.evidence.toReversed()) {
        if (e.recovery && !sessions.has(e.sessionId)) sessions.set(e.sessionId, e.recovery.runId);
      }
      let selected = sessions.entries().next().value;
      if (!selected) throw new Error(t('unavailable'));
      for (const [sessionId, runId] of sessions) {
        const copy = await workspaces?.worktree(sessionId).catch(() => null);
        if (copy && !copy.removedAt && !copy.missing) {
          selected = [sessionId, runId];
          break;
        }
      }
      return {
        sessionId: selected[0],
        source: { kind: 'experience', runId: selected[1], candidateId: candidate.candidateId },
        runNumber: null,
        roleName: candidate.name,
        verbatim: false,
        role: null,
        team: null,
      };
    });
  if (!automation || (candidates.state !== 'failed' && !candidates.value?.length)) return null;
  const disabled = busy || candidates.state === 'loading';
  const active = candidates.value?.filter((c) => !c.dismissed) ?? [];
  const dismissed = candidates.value?.filter((c) => c.dismissed) ?? [];
  const rows = (items: ExperienceCandidate[]) => (
    <ul className="flex flex-col gap-3">
      {items.map((candidate) => (
        <li
          key={candidate.candidateId}
          className="flex flex-wrap items-start justify-between gap-2"
        >
          <div className="min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]">
            <p className="text-body">
              {candidate.name}
              {candidate.commandId !== candidate.name ? ` · ${candidate.commandId}` : null}
            </p>
            <details className="text-caption text-muted-foreground">
              <summary>
                {t('counts', {
                  recovered: candidate.recoveryCount,
                  failed: candidate.disconfirmCount,
                })}
              </summary>
              <ul className="flex flex-col gap-2 pt-2">
                {candidate.evidence.map(({ sessionId, failure, recovery, programs }) => (
                  <li key={failure.verificationId} className="[overflow-wrap:anywhere]">
                    <p>
                      {t('failure', {
                        session: sessionId,
                        run: failure.runId,
                        check: failure.verificationId,
                      })}
                    </p>
                    {programs.length ? (
                      <p>{t('programs', { names: programs.join(', ') })}</p>
                    ) : null}
                    {recovery ? (
                      <p>
                        {t('recovery', { run: recovery.runId, check: recovery.verificationId })}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          </div>
          <div className="flex flex-wrap gap-1">
            {!candidate.dismissed ? (
              <Button variant="secondary" disabled={disabled} onClick={() => propose(candidate)}>
                {t('propose')}
              </Button>
            ) : null}
            <Button variant="ghost" disabled={disabled} onClick={() => void toggle(candidate)}>
              {t(candidate.dismissed ? 'restore' : 'dismiss')}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
  return (
    <section className="mt-3 flex flex-col gap-3" aria-labelledby="experience-heading">
      <h4
        id="experience-heading"
        className="text-subtitle"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {t('heading')}
      </h4>
      {candidates.state === 'failed' ? (
        <div role="alert">
          <span className="text-danger">{candidates.message}</span>
          <Button variant="ghost" onClick={() => refresh((n) => n + 1)}>
            {t('retry')}
          </Button>
        </div>
      ) : null}
      {active.length ? rows(active) : null}
      {dismissed.length ? (
        <details>
          <summary className="text-caption text-muted-foreground">
            {t('dismissed', { count: dismissed.length })}
          </summary>
          {rows(dismissed)}
        </details>
      ) : null}
      {error ? (
        <p role="alert" className="text-body text-danger">
          {error}
        </p>
      ) : null}
      {proposal.dialog}
    </section>
  );
}

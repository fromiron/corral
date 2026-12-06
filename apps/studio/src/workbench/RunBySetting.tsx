import type { AgentRole, ExternalAgent } from '@corral/contracts';
import { Badge, fontWeights, Select } from '@corral/react/components';
import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { runnerCause, useExternalAgents } from './automation.ts';

export const CORRAL_RUNNER = 'corral';

const ACCESS = { read_only: 'read', brokered_write: 'write', write_denied: 'denied' } as const;

export const writesThroughCorral = (agent: ExternalAgent) =>
  agent.accessLevel === 'brokered_write' &&
  agent.detectedVersion !== null &&
  agent.writeCheckPassed?.version === agent.detectedVersion;

export function runnerChoice(
  agent: ExternalAgent,
  review: boolean,
): { disabled: boolean; reason: 'unavailable' | 'reviewOnly' | null } {
  if (runnerCause(agent)) return { disabled: true, reason: 'unavailable' };
  if (!review && !writesThroughCorral(agent)) return { disabled: true, reason: 'reviewOnly' };
  return { disabled: false, reason: null };
}

export function RunBySetting({
  role,
  onChange,
}: {
  role: Pick<AgentRole, 'externalAgentId' | 'outputContract'>;
  onChange: (externalAgentId: string | undefined) => void;
}) {
  const t = useTranslations('Inspector');
  const te = useTranslations('ExternalAgents');
  const tt = useTranslations('TeamEditor.tags');
  const id = useId();
  const noteId = useId();
  const { automation } = useServices();
  const read = useExternalAgents();
  const agents = read.value?.agents ?? [];
  if (!automation || (!agents.length && !role.externalAgentId)) return null;
  const review = role.outputContract === 'review';
  const selected = agents.find((agent) => agent.agentId === role.externalAgentId);
  const missing = role.externalAgentId && !selected ? role.externalAgentId : null;
  const options = [
    { value: CORRAL_RUNNER, label: 'Corral' },
    ...agents.map((agent, index) => {
      const choice = runnerChoice(agent, review);
      const cause = runnerCause(agent);
      return {
        value: agent.agentId,
        label: agent.name,
        disabled: choice.disabled && agent.agentId !== role.externalAgentId,
        hint:
          choice.reason === 'unavailable' && cause
            ? t('runByUnavailable', { cause: te(`cause.${cause}`) })
            : choice.reason === 'reviewOnly'
              ? t('runByReviewOnly')
              : te(`access.${ACCESS[agent.accessLevel]}`),
        separatorBefore: index === 0,
      };
    }),
    ...(missing
      ? [{ value: missing, label: missing, disabled: true, separatorBefore: !agents.length }]
      : []),
  ];
  const runner = selected?.name ?? missing;
  return (
    <div
      className="flex flex-col gap-1 text-caption"
      data-run-by={role.externalAgentId ?? CORRAL_RUNNER}
    >
      <span
        className="flex items-center gap-2"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        <label htmlFor={id}>{t('runBy')}</label>
        {runner ? <Badge color="gray">{tt('external')}</Badge> : null}
      </span>
      <Select
        id={id}
        label={t('runBy')}
        value={role.externalAgentId ?? CORRAL_RUNNER}
        options={options}
        {...(runner ? { describedBy: noteId } : {})}
        onValueChange={(value) => onChange(value === CORRAL_RUNNER ? undefined : value)}
      />
      {runner ? (
        <p id={noteId} className="text-caption text-muted-foreground">
          {t('externalLimits', { agent: runner })}
        </p>
      ) : null}
    </div>
  );
}

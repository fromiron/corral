import type { WorkspaceBindingView } from '@corral/client';
import {
  type CheckRegistrationCandidate,
  type RunResultBundle,
  shownCriteria,
} from '@corral/contracts';
import { cn, TextAction } from '@corral/react/components';
import { ListChecks } from '@corral/react/icons';
import { useNavigate } from '@tanstack/react-router';
import { createContext, useContext } from 'react';
import { useTranslations } from 'use-intl';
import { useRegisteredCommands } from '../commandRegistry.ts';
import { touchTarget } from './CheckPreparation.tsx';
import { useCheckCandidates } from './checkCandidates.ts';
import { holdCheck } from './checkHandoff.ts';
import { useSettingsNavigation } from './navigation.ts';
import type { CopyIdentity } from './panel/tabs.ts';

export interface SessionSetup {
  sessionId: string;
  binding: WorkspaceBindingView;
  copy: CopyIdentity | null | undefined;
  hasCriteria: boolean;
}
export const CheckSetupContext = createContext<SessionSetup | null>(null);

type Suggestion = {
  binding: WorkspaceBindingView;
  candidates: readonly CheckRegistrationCandidate[];
};

export function suggestedChecks({ binding, candidates }: Suggestion) {
  const { projectId, bindingId, checksRevision } = binding;
  return { projectId, bindingId, checksRevision, candidates, manifest: true };
}

export function useRunSetup(bundle: RunResultBundle | null) {
  const session = useContext(CheckSetupContext);
  const target = bundle?.target;
  const binding =
    session &&
    bundle &&
    target &&
    bundle.status === 'succeeded' &&
    bundle.verdict?.checks.kind === 'unconfigured' &&
    bundle.changes.kind === 'snapshot' &&
    bundle.changes.files.length > 0 &&
    bundle.sessionId === session.sessionId &&
    target.projectId === session.binding.projectId &&
    target.bindingId === session.binding.bindingId &&
    ('copyGeneration' in target
      ? session.copy?.bindingId === target.bindingId &&
        session.copy.generation === target.copyGeneration
      : session.copy === null)
      ? session.binding
      : null;
  const candidates = useCheckCandidates(binding?.projectId, binding);
  return binding && candidates.length && bundle ? (
    <SetupActions
      binding={binding}
      candidates={candidates}
      criteria={
        !session?.hasCriteria &&
        !shownCriteria(bundle.criteria.rows).length &&
        !bundle.criteria.latestVerdict
      }
    />
  ) : null;
}

export function BriefSetup({
  sessionId,
  checks,
  criteria,
}: {
  sessionId: string;
  checks: boolean;
  criteria: boolean;
}) {
  const session = useContext(CheckSetupContext);
  const binding = session?.sessionId === sessionId ? session.binding : null;
  const candidates = useCheckCandidates(binding?.projectId, checks ? binding : null);
  return binding ? (
    <SetupActions
      binding={binding}
      candidates={candidates}
      criteria={criteria && !session?.hasCriteria}
    />
  ) : null;
}

function SetupActions({ binding, candidates, criteria }: Suggestion & { criteria: boolean }) {
  const navigation = useSettingsNavigation();
  const navigate = useNavigate();
  const t = useTranslations('Checks');
  const commands = useRegisteredCommands();
  const edit = criteria ? commands.find((c) => c.id === 'session:criteria' && !c.disabled) : null;
  if (!candidates.length && !edit) return null;
  return (
    <>
      {candidates.length ? (
        <TextAction
          className={cn(touchTarget, 'whitespace-normal text-foreground')}
          size="inherit"
          onClick={() => {
            const reference = holdCheck(suggestedChecks({ binding, candidates }));
            void navigate(navigation.link('project', binding.projectId, 'row:checks', reference));
          }}
        >
          <ListChecks aria-hidden size={12} />
          {t('reviewSuggested', { count: candidates.length })}
        </TextAction>
      ) : null}
      {edit ? (
        <TextAction
          className={cn(touchTarget, 'whitespace-normal text-foreground')}
          size="inherit"
          onClick={() => void edit.run()}
        >
          {t('nextCriteria')}
        </TextAction>
      ) : null}
    </>
  );
}

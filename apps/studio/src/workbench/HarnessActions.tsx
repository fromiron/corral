import type { CorralDefinition, CriteriaMatrixBlock } from '@corral/contracts';
import type { DirectiveView, RuntimeTransport } from '@corral/core';
import { Button, Tooltip } from '@corral/react/components';
import { BookPlus, FlaskConical } from '@corral/react/icons';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { useHarnessProposal } from './HarnessProposalDialog.tsx';
import { criterionId, reviewFor, stepOf } from './harnessProposal.ts';
import { useRegressionEval } from './RegressionEvalDialog.tsx';
import { runIdentity, summary } from './runIdentity.ts';

type Transport = Pick<RuntimeTransport, 'getSnapshot' | 'getRunDefinition' | 'listRuns'>;
type CriterionRow = CriteriaMatrixBlock['rows'][number];

export function useHarnessActionsShown() {
  const { mode, automation } = useServices();
  return mode === 'server' && Boolean(automation);
}

async function runNumber(transport: Transport, runId: string) {
  const all = await transport.listRuns().catch(() => []);
  const run = all.find((item) => item.runId === runId);
  return run ? runIdentity(run, all, []).number || null : null;
}

async function readRun(transport: Transport, runId: string) {
  const [{ projection }, definition, number] = await Promise.all([
    transport.getSnapshot(runId),
    transport.getRunDefinition(runId).catch(() => null),
    runNumber(transport, runId),
  ]);
  return { projection, definition, number };
}

function IconAction({
  label,
  icon,
  onClick,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
}) {
  return (
    <Tooltip content={label}>
      <Button size="icon" variant="ghost" aria-label={label} onClick={onClick}>
        {icon}
      </Button>
    </Tooltip>
  );
}

export function InstructionHarnessActions({
  sessionId,
  runId,
  directive,
}: {
  sessionId: string;
  runId: string;
  directive: Pick<
    DirectiveView,
    'directiveId' | 'targetExecutionId' | 'text' | 'origin' | 'status'
  >;
}) {
  const t = useTranslations('Proposals');
  const { transport } = useServices();
  const shown = useHarnessActionsShown();
  const proposal = useHarnessProposal();
  const regression = useRegressionEval();
  if (!shown || directive.origin !== 'user' || directive.status !== 'delivered') return null;
  const read = async () => {
    const run = await readRun(transport, runId);
    return { ...run, step: stepOf(run.projection, run.definition, directive.targetExecutionId) };
  };
  return (
    <>
      <IconAction
        label={t('proposeFrom.instruction')}
        icon={<BookPlus />}
        onClick={() =>
          proposal.begin(async () => {
            const { step, definition, number } = await read();
            return {
              sessionId,
              source: { kind: 'intervention', runId, directiveId: directive.directiveId },
              runNumber: number,
              roleName: step.roleName,
              verbatim: true,
              role: step.role,
              team: definition?.sourceTeam ?? null,
            };
          })
        }
      />
      <IconAction
        label={t('saveEval')}
        icon={<FlaskConical />}
        onClick={() =>
          regression.begin(async () => {
            const { step, number } = await read();
            return {
              sessionId,
              runId,
              runNumber: number,
              stepId: step.stepId,
              stepName: step.stepName,
              name: summary(directive.text) ?? '',
              whatWentWrong: directive.text,
              passesWhen: directive.text,
            };
          })
        }
      />
      {proposal.dialog}
      {regression.dialog}
    </>
  );
}

async function readFinding(transport: Transport, row: CriterionRow, unread: string) {
  const findings = [...row.reviewFindings.toReversed(), ...row.counterFindings.toReversed()];
  const criterion = criterionId(row.index);
  for (const finding of findings) {
    const run = await readRun(transport, finding.runId);
    const review = reviewFor(run.projection, finding.executionId, criterion);
    if (!review) continue;
    const author = run.projection.artifacts[review.targetVersionId]?.authorExecutionId;
    return {
      ...run,
      runId: finding.runId,
      review,
      criterion,
      step: stepOf(run.projection, run.definition, author),
    };
  }
  throw new Error(unread);
}

export function CriterionHarnessActions({
  sessionId,
  row,
}: {
  sessionId: string;
  row: CriterionRow;
}) {
  const t = useTranslations('Proposals');
  const { transport } = useServices();
  const shown = useHarnessActionsShown();
  const proposal = useHarnessProposal();
  const regression = useRegressionEval();
  const unread = useTranslations('Compare')('readFailed');
  const findings = [...row.reviewFindings, ...row.counterFindings];
  if (!shown || findings.length === 0) return null;
  return (
    <span className="inline-flex items-center gap-0.5" data-criterion-actions={row.index}>
      <IconAction
        label={t('proposeFrom.finding')}
        icon={<BookPlus />}
        onClick={() =>
          proposal.begin(async () => {
            const found = await readFinding(transport, row, unread);
            return {
              sessionId,
              source: {
                kind: 'finding',
                runId: found.runId,
                reviewVersionId: found.review.reviewVersionId,
                criterionId: found.criterion,
              },
              runNumber: found.number,
              roleName: found.step.roleName,
              verbatim: false,
              role: found.step.role,
              team: found.definition?.sourceTeam ?? null,
            };
          })
        }
      />
      <IconAction
        label={t('saveEval')}
        icon={<FlaskConical />}
        onClick={() =>
          regression.begin(async () => {
            const found = await readFinding(transport, row, unread);
            return {
              sessionId,
              runId: found.runId,
              runNumber: found.number,
              stepId: found.step.stepId,
              stepName: found.step.stepName,
              name: summary(row.text) ?? '',
              whatWentWrong: findings.map((finding) => finding.text).join('\n'),
              passesWhen: row.text,
            };
          })
        }
      />
      {proposal.dialog}
      {regression.dialog}
    </span>
  );
}

export function DefinitionProposals({
  sessionId,
  runId,
  roles,
  definition,
}: {
  sessionId: string;
  runId: string;
  roles: readonly { id: string; name: string }[];
  definition: CorralDefinition | null;
}) {
  const t = useTranslations('Proposals');
  const { transport } = useServices();
  const shown = useHarnessActionsShown();
  const proposal = useHarnessProposal();
  if (!shown || roles.length === 0) return null;
  return (
    <div data-definition-proposals className="flex flex-wrap items-center gap-2">
      {roles.map((role) => (
        <Button
          key={role.id}
          variant="tertiary"
          onClick={() =>
            proposal.begin(async () => ({
              sessionId,
              source: { kind: 'fork', runId, roleId: role.id },
              runNumber: await runNumber(transport, runId),
              roleName: role.name,
              verbatim: false,
              role: definition?.roles.find((item) => item.id === role.id) ?? null,
              team: definition?.sourceTeam ?? null,
            }))
          }
        >
          <BookPlus aria-hidden="true" />
          {t('proposeFrom.definition', { role: role.name })}
        </Button>
      ))}
      {proposal.dialog}
    </div>
  );
}

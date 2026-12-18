import type { CriteriaMatrixBlock } from '@corral/contracts';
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

type Transport = Pick<RuntimeTransport, 'getSnapshot' | 'getRunSnapshot' | 'listRuns'>;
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
  const [{ projection }, snapshot, number] = await Promise.all([
    transport.getSnapshot(runId),
    transport.getRunSnapshot(runId).catch(() => null),
    runNumber(transport, runId),
  ]);
  return { projection, snapshot, number };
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
    return { ...run, step: stepOf(run.projection, run.snapshot, directive.targetExecutionId) };
  };
  return (
    <>
      <IconAction
        label={t('proposeFrom.instruction')}
        icon={<BookPlus />}
        onClick={() =>
          proposal.begin(async () => {
            const { step, number } = await read();
            return {
              sessionId,
              source: { kind: 'intervention', runId, directiveId: directive.directiveId },
              runNumber: number,
              agentName: step.stepName,
              verbatim: true,
              skills: step.skills,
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
      step: stepOf(run.projection, run.snapshot, author),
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
              agentName: found.step.stepName,
              verbatim: false,
              skills: found.step.skills,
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

import type { HarnessProposal, SharedConfigStatus } from '@corral/contracts';
import {
  Badge,
  Banner,
  BannerActions,
  BannerTitle,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Provenance,
  Select,
  Textarea,
} from '@corral/react/components';
import { Link } from '@tanstack/react-router';
import { lazy, type ReactNode, Suspense, useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { conflictCode, failureText } from './automation.ts';
import {
  beforeText,
  type ProposalContext,
  type TargetChoice,
  targetChoices,
  targetKey,
} from './harnessProposal.ts';

const FileDiff = lazy(() =>
  import('../pages/changes/ReviewPage.tsx').then((module) => ({ default: module.FileDiff })),
);

const AGENT_SUMMARY = { kind: 'agent_summary' } as const;

interface Flow {
  context: ProposalContext;
  choices: TargetChoice[];
  key: string;
  proposal: HarnessProposal | null;
  text: string;
  editing: boolean;
  requestId: string;
  stale: boolean;
}

const newRequestId = () => `apply_${crypto.randomUUID()}`;

export function useHarnessProposal(): {
  begin: (load: () => Promise<ProposalContext>) => void;
  dialog: ReactNode;
} {
  const t = useTranslations('Proposals');
  const { transport, automation, repository, workspaces, harnesses } = useServices();
  const [open, setOpen] = useState(false);
  const [flow, setFlow] = useState<Flow | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  const draft = async (base: Flow, key: string) => {
    if (!automation) return;
    const choice = base.choices.find((item) => item.key === key);
    if (!choice) return;
    setFlow({ ...base, key, proposal: null, stale: false });
    const proposal = await automation.createHarnessProposal(base.context.sessionId, {
      source: base.context.source,
      target: choice.target,
    });
    setFlow({
      ...base,
      key,
      proposal,
      text: proposal.text,
      editing: false,
      requestId: newRequestId(),
      stale: false,
    });
  };
  const choicesFor = async (context: ProposalContext) => {
    const session = await repository.getSession(context.sessionId).catch(() => null);
    const [worktree, shared, entries, books] = await Promise.all([
      workspaces?.worktree(context.sessionId).catch(() => null) ?? null,
      session && automation
        ? automation.sharedConfig(session.projectId).catch((): SharedConfigStatus | null => null)
        : null,
      harnesses?.entries().catch(() => []) ?? [],
      session && context.source.kind === 'experience'
        ? transport?.playbookCatalog?.(session.projectId, session.sessionId).catch(() => null)
        : null,
    ]);
    const names = new Map(
      entries
        .filter((entry) => entry.kind === 'skill')
        .map((entry) => [`${entry.resourceHash}:${entry.entry}`, entry.name]),
    );
    const choices = targetChoices({
      context,
      worktree: Boolean(worktree && !worktree.removedAt && !worktree.missing),
      shared,
      installedSkills: entries.filter(
        (entry) => entry.kind === 'skill' && !entry.successor && !entry.archivedAt,
      ),
      skillLabel: (ref) => names.get(`${ref.resourceHash}:${ref.entry}`) ?? null,
      labels: {
        skill: (skill) => t('targets.skill', { skill }),
        worktree: (path) => t('targets.worktree', { path }),
        noWorktree: t('noWorktree'),
      },
    });
    for (const file of books?.files ?? []) {
      if (!file.trusted || file.target.scope === 'repository') continue;
      const target = {
        kind: 'playbook' as const,
        location: file.target,
        expected: file.version,
        id: file.snapshot.id,
      };
      const name = file.snapshot.content.name;
      choices.push({
        target,
        name,
        key: targetKey(target),
        label: t('playbookTarget', { name }),
        disabled: null,
      });
    }
    return choices;
  };
  const begin = (load: () => Promise<ProposalContext>) => {
    setOpen(true);
    setFlow(null);
    void run(async () => {
      const context = await load();
      const choices = await choicesFor(context);
      const preferred =
        context.source.kind === 'experience'
          ? choices.find((choice) => choice.target.kind === 'worktree' && !choice.disabled)
          : null;
      const first = preferred ?? choices.find((choice) => !choice.disabled) ?? choices[0];
      const base: Flow = {
        context,
        choices,
        key: first?.key ?? '',
        proposal: null,
        text: '',
        editing: false,
        requestId: newRequestId(),
        stale: false,
      };
      setFlow(base);
      if (first && !first.disabled) await draft(base, first.key);
    });
  };
  const close = () => {
    setOpen(false);
    setFlow(null);
    setError('');
  };
  const edit = async (current: Flow, proposal: HarnessProposal) =>
    !automation || current.text === proposal.text
      ? proposal
      : automation.editHarnessProposal(
          current.context.sessionId,
          proposal.proposalId,
          current.text,
        );
  const dialog = open ? (
    <ProposalDialog
      flow={flow}
      busy={busy}
      error={error}
      onClose={close}
      onEdit={(text) => flow && setFlow({ ...flow, text })}
      onToggle={() =>
        void run(async () => {
          if (!flow) return;
          if (!flow.editing || !flow.proposal) return setFlow({ ...flow, editing: !flow.editing });
          const proposal = await edit(flow, flow.proposal);
          setFlow({ ...flow, proposal, text: proposal.text, editing: false });
        })
      }
      onRetarget={(key) =>
        void run(async () => {
          if (!flow) return;
          const previous = flow.proposal;
          if (previous?.status === 'draft' && automation)
            await automation
              .dismissHarnessProposal(flow.context.sessionId, previous.proposalId)
              .catch(() => undefined);
          await draft(flow, key);
        })
      }
      onRedraft={() =>
        void run(async () => {
          if (flow) await draft(flow, flow.key);
        })
      }
      onDismiss={() =>
        void run(async () => {
          if (flow?.proposal && automation)
            await automation.dismissHarnessProposal(
              flow.context.sessionId,
              flow.proposal.proposalId,
            );
          close();
        })
      }
      onApply={() =>
        void run(async () => {
          const current = flow?.proposal;
          if (!flow || !current || !automation) return;
          const edited = await edit(flow, current);
          try {
            const applied = await automation.applyHarnessProposal(
              flow.context.sessionId,
              edited.proposalId,
              flow.requestId,
            );
            setFlow({ ...flow, proposal: applied, text: applied.text, editing: false });
          } catch (failure) {
            if (conflictCode(failure) === 'REVISION_CONFLICT')
              return setFlow({ ...flow, proposal: edited, stale: true });
            setFlow({ ...flow, proposal: edited });
            throw failure;
          }
        })
      }
    />
  ) : null;
  return { begin, dialog };
}

function ProposalDialog({
  flow,
  busy,
  error,
  onClose,
  onEdit,
  onToggle,
  onRetarget,
  onRedraft,
  onDismiss,
  onApply,
}: {
  flow: Flow | null;
  busy: boolean;
  error: string;
  onClose: () => void;
  onEdit: (text: string) => void;
  onToggle: () => void;
  onRetarget: (key: string) => void;
  onRedraft: () => void;
  onDismiss: () => void;
  onApply: () => void;
}) {
  const t = useTranslations('Proposals');
  const te = useTranslations('EditProposals');
  const targetId = useId();
  const context = flow?.context;
  const proposal = flow?.proposal ?? null;
  const choices = flow?.choices ?? [];
  const key = flow?.key ?? '';
  const choice = choices.find((item) => item.key === key);
  const label = choice?.label ?? '';
  const target = proposal?.target ?? choice?.target;
  const shared = target?.kind === 'shared_config';
  const applied = proposal?.status === 'applied' ? proposal : null;
  const draft = proposal?.status === 'draft' ? proposal : null;
  const blocked =
    !draft ||
    draft.alreadyPresent ||
    !flow ||
    flow.stale ||
    shared ||
    Boolean(choice?.disabled) ||
    (flow.editing && !flow.text.trim());
  const path =
    target?.kind === 'worktree' || target?.kind === 'shared_config'
      ? target.path
      : target?.kind === 'skill'
        ? target.key.entry
        : '';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="xl" className="flex max-h-[90dvh] flex-col gap-3 overflow-auto">
        <DialogHeader>
          <DialogTitle>{label ? t('title', { target: label }) : t('propose')}</DialogTitle>
        </DialogHeader>
        {context ? (
          <p className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
            <span>{t(`note.${context.source.kind}`)}</span>
            <span>
              {context.source.kind === 'experience'
                ? t('experienceSource', { session: context.sessionId, run: context.source.runId })
                : t('source', {
                    number: context.runNumber ?? context.source.runId,
                    role: context.agentName,
                  })}
            </span>
            {context.verbatim ? (
              <Badge color="gray" data-origin="yours">
                {t('origin.yours')}
              </Badge>
            ) : context.source.kind === 'finding' ? (
              <Provenance provenance={AGENT_SUMMARY} />
            ) : null}
          </p>
        ) : null}
        {choices.length ? (
          <div className="flex flex-col gap-1 text-caption">
            <label htmlFor={targetId}>{t('target')}</label>
            <Select
              id={targetId}
              label={t('target')}
              value={key}
              disabled={busy || Boolean(applied)}
              options={choices.map((item) => ({
                value: item.key,
                label: item.label,
                disabled: Boolean(item.disabled),
                ...(item.disabled ? { hint: item.disabled } : {}),
              }))}
              onValueChange={(next) => {
                if (next !== key) onRetarget(next);
              }}
            />
          </div>
        ) : null}
        {busy && !proposal ? (
          <p role="status" className="text-body text-muted-foreground">
            {te('busy')}
          </p>
        ) : null}
        {choice?.disabled ? (
          <p className="text-body text-warning">{choice.disabled}</p>
        ) : shared ? (
          <p className="text-body text-warning">{t('sharedTarget', { target: label })}</p>
        ) : null}
        {flow?.stale ? (
          <Banner status="warning" role="status">
            <BannerTitle>{t('stale')}</BannerTitle>
            <BannerActions>
              <Button variant="secondary" disabled={busy} onClick={onRedraft}>
                {t('redraft')}
              </Button>
            </BannerActions>
          </Banner>
        ) : null}
        {draft?.alreadyPresent ? (
          <p role="status" className="text-body text-muted-foreground">
            {t('same', { target: label })}
          </p>
        ) : null}
        {flow && proposal ? (
          <>
            <div className="flex justify-end">
              <Button
                variant="tertiary"
                disabled={busy || !draft}
                aria-pressed={flow.editing}
                onClick={onToggle}
              >
                {flow.editing ? t('showDiff') : t('editDraft')}
              </Button>
            </div>
            {flow.editing ? (
              <Textarea
                aria-label={t('editDraft')}
                rows={14}
                spellCheck={false}
                className="font-mono"
                value={flow.text}
                onChange={(event) => onEdit(event.target.value)}
              />
            ) : (
              <section
                aria-label={t('title', { target: label })}
                // biome-ignore lint/a11y/noNoninteractiveTabindex: a long diff scrolls inside itself and must be reachable by keyboard
                tabIndex={0}
                data-proposal-diff
                className="max-h-[50dvh] min-h-0 overflow-auto rounded-lg border border-border"
              >
                <Suspense fallback={null}>
                  <FileDiff
                    path={path}
                    loadKey={`${proposal.proposalId}:${proposal.diff.length}:${proposal.text.length}`}
                    load={async () => ({
                      before: { kind: 'text', text: beforeText(proposal.diff) ?? proposal.text },
                      after: { kind: 'text', text: proposal.text },
                    })}
                  />
                </Suspense>
              </section>
            )}
          </>
        ) : null}
        <p data-proposal-fact className="text-caption text-muted-foreground">
          {t('untouched')}
        </p>
        {applied ? <AppliedLine proposal={applied} name={choice?.name ?? label} /> : null}
        {error ? (
          <p role="alert" className="text-body text-danger">
            {error}
          </p>
        ) : null}
        <DialogFooter className="flex-wrap">
          {draft ? (
            <Button variant="tertiary" disabled={busy} onClick={onDismiss}>
              {te('dismiss')}
            </Button>
          ) : null}
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {te('close')}
          </Button>
          {applied ? null : (
            <Button disabled={busy || blocked} onClick={onApply}>
              {t(target?.kind === 'worktree' ? 'applyWorktree' : 'applyLibrary')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AppliedLine({ proposal, name }: { proposal: HarnessProposal; name: string }) {
  const t = useTranslations('Proposals');
  const target = proposal.target;
  if (target.kind === 'worktree')
    return (
      <p role="status" className="flex flex-wrap items-center gap-2 text-body">
        <span>{t('applied.worktree', { path: target.path })}</span>
        <Button
          variant="tertiary"
          render={
            <Link
              to="/sessions/$sessionId"
              params={{ sessionId: proposal.sessionId }}
              search={{ panel: 'changes' as const }}
            />
          }
        >
          {t('openChanges')}
        </Button>
      </p>
    );
  return (
    <p role="status" className="text-body">
      {target.kind === 'playbook'
        ? t('appliedPlaybook', { name })
        : target.kind === 'skill'
          ? t('applied.skill', { skill: name })
          : t('applied.worktree', { path: target.path })}
    </p>
  );
}

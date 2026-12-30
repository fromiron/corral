import type { RunResultBundle, WorkRequest } from '@corral/contracts';
import {
  type RunSnapshot,
  type RunSummary,
  requestMode,
  type SessionEntry,
  summarizeChecks,
} from '@corral/core';
import { checkCoverage, reviewNeeds } from './runResult.ts';

export type ChatEdit = 'edit' | 'typo';

export function foldedAnswer(body: Element) {
  return (
    body
      .closest('[data-testid="chat-result"]')
      ?.querySelector<HTMLButtonElement>('[data-expand-answer][aria-expanded="false"]') ?? undefined
  );
}

const asksForReasoning = [
  /\b(?:why|how|what|which|whether|should|tell me|make sure|verify|explain|explanation|analy[sz]e|analysis|review|plan|propose|recommend|investigate|compare|discuss|describe|evaluate|audit|design)\b/iu,
  /왜|어떻게|무엇|뭐가|알려|하는지|할지|분석|설계|계획|설명|검토|비교|추천|조사|의견|평가|제안|리뷰/u,
  /\b(?:approve|decide|choose|pick|approval|decision)\b|승인|판단|결정|골라|선택해/iu,
];
const englishEdit =
  /\b(?:fix|change|update|edit|correct|implement|replace|add|create|build|make|write|remove|delete|rename|refactor|improve|optimi[sz]e|move|merge|redesign|rewrite|adjust|increase|decrease|reduce|raise|lower|shorten|extend|prevent|support|enable|disable|restore|resolve|apply|patch)\b/iu;
const koreanEdit =
  /수정|고쳐|고치|만들|바꿔|바꾸|개편|변경|개선|정리|변환|추가|제거|삭제|구현|적용|해결|최적화|리팩터링|작성|지원|막아|복구|교체|옮겨|줄여|늘려|높여|낮춰|키워/u;
const typo = /\b(?:typo|misspelling|spelling mistake)\b|오타|맞춤법/iu;

const reviewTarget = new RegExp(
  String.raw`(\b(?:the|a|this|that|our)|${englishEdit.source})\s+review(?=\s+(?:page|screen|tab|form|button)\b)`,
  'giu',
);
const politeEnglishEdit = new RegExp(
  String.raw`^(?:can|could|would) you (?:please )?${englishEdit.source}\s`,
  'iu',
);
const politeKoreanEdit = new RegExp(
  String.raw`(?:${koreanEdit.source})(?:해|어)?\s*(?:줄래요?|줄\s*수\s*있(?:어|어요|나요|을까요?))[?？]$`,
  'u',
);

function asksForEdit(text: string) {
  const request = text
    .trim()
    .replace(reviewTarget, '$1')
    .replace(/리뷰(?=\s*(?:페이지|화면|탭|버튼|폼))/gu, '');
  if (asksForReasoning.some((rule) => rule.test(request))) return false;
  if (!/[?？]/u.test(request)) return englishEdit.test(request) || koreanEdit.test(request);
  if (
    !/^[^?？\n.,;!。！]+[?？]$/u.test(request) ||
    /\b(?:and|or|if|unless)\b|또는|아니면/iu.test(request)
  )
    return false;
  return politeEnglishEdit.test(request) || politeKoreanEdit.test(request);
}

function editRequest(entry: SessionEntry | undefined, run: RunSummary, work: WorkRequest | null) {
  if (
    entry &&
    (entry.runId !== run.runId ||
      entry.state !== 'started' ||
      (entry.intent !== 'next' && entry.intent !== 'queue') ||
      entry.answerLayout ||
      entry.meetingHandoff ||
      entry.pullRequest ||
      entry.taskScope === 'review_only' ||
      entry.start?.taskScope === 'review_only' ||
      entry.start?.userApproval)
  )
    return null;
  if (
    run.work &&
    (run.work.paused ||
      run.work.phase !== 'completed' ||
      !work ||
      work.approval ||
      work.requestId !== run.requestId ||
      work.sessionId !== run.sessionId ||
      work.currentRunId !== run.runId ||
      work.input.taskScope === 'review_only' ||
      work.checks?.some((check) => check.runId === run.runId && check.verdict !== 'pass'))
  )
    return null;
  const text = entry?.text ?? work?.input.brief;
  if (!text || requestMode(text) === 'plan') return null;
  let intent = text;
  if (
    /\band verify (?:it|this|the (?:change|fix)) (?:with|using)\b|(?:검사|테스트)로\s*확인|검증해/iu.test(
      text,
    )
  ) {
    if (!entry?.start?.checkIds?.length && !work?.options.checkIds?.length) return null;
    intent = text.replace(/\band verify (?:it|this|the (?:change|fix)) (?:with|using)\b/iu, '');
  }
  return asksForEdit(intent) ? text : null;
}

function needsAttention(bundle: RunResultBundle) {
  const { verdict, criteria, sessionReview } = bundle;
  const coverage = checkCoverage(bundle);
  return (
    verdict?.runStatus !== 'succeeded' ||
    verdict.nextAction !== 'review_changes' ||
    verdict.unresolvedToolFailures ||
    verdict.usageCompleteness === 'partial_unreported' ||
    (verdict.checks.kind === 'evaluated' &&
      verdict.checks.passed !== verdict.checks.evaluatedTotal) ||
    coverage.fail ||
    coverage.unconfirmed.length ||
    coverage.advised.length ||
    coverage.earlier.length ||
    criteria.reviewPending ||
    (criteria.latestVerdict && criteria.latestVerdict !== 'pass') ||
    bundle.proposals.some((proposal) => proposal.state === 'pending') ||
    bundle.claims.some((claim) => claim.status === 'contradicted') ||
    bundle.observedCommands?.some(
      (command) => command.outcome !== 'exited' || command.exitCode !== 0,
    ) ||
    bundle.integrations.some((item) => item.state !== 'applied' || item.revert) ||
    Object.values(reviewNeeds(sessionReview)).some(Boolean)
  );
}

export function chatEdit(
  entry: SessionEntry | undefined,
  run: RunSummary,
  work: WorkRequest | null,
  bundle: RunResultBundle | null,
): ChatEdit | 'checking' | null {
  if (
    run.status !== 'succeeded' ||
    run.aside ||
    run.hasPendingInteractions ||
    !bundle ||
    bundle.status !== 'succeeded' ||
    bundle.sessionId !== run.sessionId ||
    bundle.runId !== run.runId ||
    bundle.source !== 'worktree' ||
    bundle.ownerUnconfirmed ||
    !bundle.target ||
    !('copyGeneration' in bundle.target) ||
    bundle.target.sessionId !== run.sessionId ||
    (run.projectId && bundle.target.projectId !== run.projectId)
  )
    return null;
  const { changes } = bundle;
  if (
    changes.kind !== 'snapshot' ||
    !changes.from ||
    !changes.to ||
    changes.from === changes.to ||
    !changes.files.length ||
    changes.partial?.length ||
    bundle.verdict?.changedFilesCount !== changes.files.length ||
    needsAttention(bundle)
  )
    return null;
  const request = editRequest(entry, run, work);
  if (!request) return null;
  if (
    bundle.verdict.checks.kind === 'running' ||
    bundle.checkQueue.some((item) => item.state !== 'skipped') ||
    bundle.checks.some((row) => row.state === 'running' || row.state === 'queued') ||
    bundle.sessionReview?.check?.state === 'running'
  )
    return 'checking';
  const [file] = changes.files;
  return file &&
    changes.files.length === 1 &&
    file.status === 'modified' &&
    !file.binary &&
    file.additions === 1 &&
    file.deletions === 1 &&
    typo.test(request)
    ? 'typo'
    : 'edit';
}

export type EditChecks =
  | { state: 'pass' | 'unconfirmed'; count: number }
  | { state: 'partial'; passed: number; total: number }
  | { state: 'unconfigured' }
  | { state: 'not_run' };

export function editChecks(
  bundle: RunResultBundle,
  entry: SessionEntry | undefined,
  work: WorkRequest | null,
  selection: RunSnapshot['checks'],
): EditChecks {
  const { changes, verdict, runId } = bundle;
  const counts = verdict?.checks;
  const current = work?.checks?.filter((check) => check.runId === runId) ?? [];
  const required = new Set([
    ...(selection?.checkIds ?? []),
    ...(entry?.start?.checkIds ?? []),
    ...(work?.options.checkIds ?? []),
    ...current.map((row) => row.commandId),
  ]);
  const commands = new Set([
    ...required,
    ...bundle.checks.map((row) => row.commandId),
    ...bundle.checkQueue.map((row) => row.commandId),
  ]);
  const missing = counts && counts.kind !== 'unconfigured' ? (counts.unconfirmed ?? 0) : 0;
  if (!commands.size && !missing && (counts?.kind === 'unconfigured' || counts?.kind === 'not_run'))
    return { state: counts.kind };
  const total =
    counts?.kind === 'evaluated'
      ? Math.max(commands.size, counts.evaluatedTotal + missing) + counts.unconfiguredSiblings
      : Math.max(commands.size, missing);
  const unconfirmed = { state: 'unconfirmed', count: total } as const;
  if (
    counts?.kind !== 'evaluated' ||
    changes.kind !== 'snapshot' ||
    (work?.target &&
      (work.target.runId !== runId || (work.target.tree && work.target.tree !== changes.to)))
  )
    return unconfirmed;
  const reports = summarizeChecks(bundle.checks, bundle.checkQueue).passed;
  if (reports.length > counts.passed) return unconfirmed;
  const passed = reports.filter((row) => {
    if (!row.verificationId || row.advisory || row.tree !== changes.to) return false;
    if (row.match === 'end_tree') return !required.has(row.commandId);
    if (!row.qualifiesForRunEnd) return false;
    if (
      selection?.checkIds.includes(row.commandId) &&
      (selection.revision !== row.configRevision ||
        selection.projectId !== bundle.target?.projectId)
    )
      return false;
    if (!work || !required.has(row.commandId)) return true;
    const matches = current.filter((check) => check.commandId === row.commandId);
    return (
      matches.length > 0 &&
      matches.every(
        (check) =>
          check.verificationId === row.verificationId &&
          check.verdict === 'pass' &&
          !check.reason &&
          !check.advisory &&
          (!check.tree || check.tree === row.tree) &&
          (!check.configRevision || check.configRevision === row.configRevision) &&
          (!check.fingerprint || check.fingerprint === row.fingerprint),
      )
    );
  }).length;
  if (!passed) return unconfirmed;
  return passed === total ? { state: 'pass', count: passed } : { state: 'partial', passed, total };
}

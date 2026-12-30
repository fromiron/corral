import type { RunResultBundle, WorkRequest } from '@corral/contracts';
import { type RunSummary, requestMode, type SessionEntry } from '@corral/core';
import { checkCoverage, latestChecks, reviewNeeds } from './runResult.ts';

export type ChatEdit = 'edit' | 'typo';

export function foldedAnswer(body: Element) {
  return (
    body
      .closest('[data-testid="chat-result"]')
      ?.querySelector<HTMLButtonElement>('[data-expand-answer][aria-expanded="false"]') ?? undefined
  );
}

const asksForReasoning = [
  /[?？]|\b(?:why|how|what|whether|should I|tell me|explain|analy[sz]e|analysis|review|plan|propose|recommend|investigate|compare|discuss|describe|evaluate|audit|design)\b/iu,
  /왜|어떻게|무엇|뭐가|알려|하는지|할지|분석|설계|계획|설명|검토|비교|추천|조사|의견|평가|제안|리뷰/u,
  /\b(?:approve|decide|choose|pick|approval)\b|승인|판단|결정|골라/iu,
];
const asksForEdit = [
  /\b(?:fix|change|update|edit|correct|implement|replace|add|create|build|make|write|remove|delete|rename|refactor|improve|optimi[sz]e|move|merge|redesign|rewrite|adjust|prevent|support|enable|disable|restore|resolve|apply|patch)\b/iu,
  /수정|고쳐|고치|만들|바꿔|바꾸|개편|변경|개선|정리|변환|추가|제거|삭제|구현|적용|해결|최적화|리팩터링|작성|지원|막아|복구|교체|옮겨/u,
];
const typo = /\b(?:typo|misspelling|spelling mistake)\b|오타|맞춤법/iu;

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
  if (!text || requestMode(text) === 'plan' || asksForReasoning.some((rule) => rule.test(text)))
    return null;
  return asksForEdit.some((rule) => rule.test(text)) ? text : null;
}

function needsAttention(bundle: RunResultBundle) {
  const { verdict, criteria, sessionReview } = bundle;
  const coverage = checkCoverage(bundle);
  return (
    verdict?.runStatus !== 'succeeded' ||
    verdict.nextAction !== 'review_changes' ||
    verdict.unresolvedToolFailures ||
    verdict.usageCompleteness === 'partial_unreported' ||
    (verdict.checks.kind !== 'unconfigured' &&
      (verdict.checks.kind !== 'evaluated' ||
        verdict.checks.passed !== verdict.checks.evaluatedTotal ||
        verdict.checks.unconfirmed)) ||
    coverage.fail ||
    coverage.unconfirmed.length ||
    coverage.advised.length ||
    coverage.earlier.length ||
    bundle.checkQueue.some((item) => item.state !== 'skipped') ||
    bundle.checks.some((row) => row.state === 'running' || row.state === 'queued') ||
    criteria.reviewPending ||
    (criteria.latestVerdict && criteria.latestVerdict !== 'pass') ||
    bundle.proposals.some((proposal) => proposal.state === 'pending') ||
    bundle.claims.some((claim) => claim.status === 'contradicted') ||
    bundle.observedCommands?.some(
      (command) => command.outcome !== 'exited' || command.exitCode !== 0,
    ) ||
    bundle.integrations.some((item) => item.state !== 'applied' || item.revert) ||
    sessionReview?.check?.state === 'running' ||
    Object.values(reviewNeeds(sessionReview)).some(Boolean)
  );
}

export function chatEdit(
  entry: SessionEntry | undefined,
  run: RunSummary,
  work: WorkRequest | null,
  bundle: RunResultBundle | null,
): ChatEdit | null {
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

export function confirmedEditChecks(
  bundle: RunResultBundle,
  entry: SessionEntry | undefined,
  work: WorkRequest | null,
  required: readonly string[] = [],
): number {
  const { changes, verdict, runId } = bundle;
  const counts = verdict?.checks;
  if (
    counts?.kind !== 'evaluated' ||
    !counts.passed ||
    counts.passed !== counts.evaluatedTotal ||
    counts.unconfirmed ||
    counts.unconfiguredSiblings ||
    bundle.checkQueue.length ||
    changes.kind !== 'snapshot' ||
    changes.partial?.length ||
    (work?.target &&
      (work.target.runId !== runId || (work.target.tree && work.target.tree !== changes.to)))
  )
    return 0;
  const checks = latestChecks(bundle.checks);
  if (
    checks.length !== counts.passed ||
    checks.some(
      (row) =>
        row.state !== 'completed' ||
        row.verdict !== 'pass' ||
        row.advisory ||
        row.reason ||
        row.match !== 'run' ||
        !row.qualifiesForRunEnd ||
        !row.matchesFinalTree ||
        row.tree !== changes.to ||
        row.matchesQueue === false,
    )
  )
    return 0;
  const passed = new Map(checks.map((check) => [check.commandId, check]));
  const current = work?.checks?.filter((check) => check.runId === runId) ?? [];
  for (const check of current) {
    const row = passed.get(check.commandId);
    if (
      !row ||
      row.verificationId !== check.verificationId ||
      check.verdict !== 'pass' ||
      check.reason ||
      check.advisory ||
      (check.tree && check.tree !== row.tree) ||
      (check.configRevision && check.configRevision !== row.configRevision) ||
      (check.fingerprint && check.fingerprint !== row.fingerprint)
    )
      return 0;
  }
  const ids = [...required, ...(entry?.start?.checkIds ?? []), ...(work?.options.checkIds ?? [])];
  return ids.every((id) => passed.has(id) && (!work || current.some((row) => row.commandId === id)))
    ? passed.size
    : 0;
}

const keepFullAnswer = [
  /[?？⚠❌🚨]|\b(?:warnings?|caution|important|alert|risks?|errors?|fail(?:ed|s|ing|ures?)?|limitations?|caveats?|todo|except|but|however|still)\b/iu,
  /\b(?:breaking|destructive|data loss|deletes?|erases?|overwrites?)\b|손실|삭제됩니다|덮어씁니다/iu,
  /주의|경고|중요|위험|오류|실패|한계|제한|다만|하지만|제외|유의|제약/u,
  /\b(?:blocked|pending|awaiting|remaining|remains?|incomplete|partial(?:ly)?|unfinished|unresolved|outstanding|interrupted|cancell?ed|deferred)\b/iu,
  /\b(?:unverified|untested|skipped|omitted|cannot|unable|not|never|unavailable|missing|timed out|no (?:tests?|checks?))\b|n['’]t\b/iu,
  /\bexit(?:ed)?(?: with)?(?: code| status)?\s*[:=]?\s*[1-9]\d*\b/iu,
  /미실행|미수행|미확인|미완|미해결|미검증|미적용|미반영|미구현|불가|못했|못한|못하|않았|않은|없었|없습니다|없어요|안 했/u,
  /남았|남아|남은|일부|아직|중단|취소|건너뛰|보류|차단|실행 전|검사 전|생략|누락/u,
  /\b(?:needs?|requires?|must|approve|approval|confirm|choose|pick|decisions?|please|next steps?)\b/iu,
  /승인|필요|결정|선택|요청드|주세요|해야|할까요|다음 단계/u,
];
const changed =
  /\b(?:fixed|changed|updated|edited|corrected|implemented|replaced|added|created|built|wrote|removed|deleted|renamed|refactored|improved|optimi[sz]ed|moved|merged|redesigned|rewrote|adjusted|prevented|enabled|disabled|restored|resolved|applied|patched|cleared|now [a-z]+)\b|(?:수정|개편|변경|개선|추가|제거|삭제|구현|적용|해결|최적화|정리|지원|교체|복구)(?:했|됐|되었)|바꿨|고쳤|만들었|옮겼|줄였|늘렸|넣었|없앴|막았/iu;

function concreteChange(sentence: string) {
  if (!/\s/u.test(sentence) || !changed.test(sentence)) return false;
  const subject = sentence
    .replace(changed, '')
    .replace(/\b(?:I|we|it|that|this|all|everything|the|issue|problem)\b/giu, '');
  return /[\p{L}\p{N}]{2}/u.test(subject);
}

export function editSummary(text: string): string | null {
  const source = text.trim();
  if (
    !source ||
    typeof Intl.Segmenter !== 'function' ||
    keepFullAnswer.some((rule) => rule.test(source))
  )
    return null;
  const first = source.split(/\r?\n/u, 1)[0] ?? '';
  if (/^(?:#|>|[-+*]\s|\d+[.)]\s|```|~~~|\||<)/u.test(first)) return null;
  let excerpt = '';
  let count = 0;
  for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(
    first,
  )) {
    if (!count && !concreteChange(segment.trim())) return null;
    if (count === 2 || excerpt.length + segment.trimEnd().length > 260) break;
    excerpt += segment;
    count++;
  }
  const summary = excerpt.trim();
  return summary && /[.!。！][”"'’)*\]]*$/u.test(summary) ? summary : null;
}

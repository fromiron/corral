import type {
  BriefPresentation,
  FileChangeView,
  ProofBriefDetails,
  VerificationResultView,
} from '@corral/client';
import type { ChecksCompareBlock, DiagramDiffBlock, ProofBriefView } from '@corral/contracts';
import { loginBug, loginFix } from './examples.ts';

const copy = {
  en: {
    title: 'Sign in after logout',
    summary: 'Signing out now clears the previous session.',
    redirect: 'Signing out also opens the sign-in page.',
    impact: 'You can sign back in without reusing the previous session.',
    next: 'You can choose an account as soon as you sign out.',
    signOut: 'Sign out',
    before: 'Session stays active',
    after: 'Session cleared',
    failed: 'Sign-in blocked',
    passed: 'Sign in again',
    open: 'Sign-in page opens',
  },
  ko: {
    title: '로그아웃 후 재로그인',
    summary: '로그아웃할 때 이전 세션을 지우도록 변경했습니다.',
    redirect: '로그아웃하면 로그인 화면이 바로 열립니다.',
    impact: '이전 세션이 남지 않아 로그아웃 직후에도 다시 로그인할 수 있습니다.',
    next: '로그아웃 직후 다른 계정으로 로그인할 수 있습니다.',
    signOut: '로그아웃',
    before: '이전 세션 유지',
    after: '이전 세션 삭제',
    failed: '재로그인 실패',
    passed: '재로그인 가능',
    open: '로그인 화면 열기',
  },
};

const notRun = { kind: 'unavailable', reason: 'not_run' } as const;

function checksFor(
  baseTree: string,
  headTree: string,
  reports: VerificationResultView[],
): ChecksCompareBlock {
  const latest = (tree: string) =>
    reports.find(
      (record) => record.tree === tree && record.commandId === 'demo-login' && record.report,
    );
  const side = (record: VerificationResultView | undefined) =>
    record?.report?.endedAt && record.report.verdict !== 'not_evaluated'
      ? {
          verdict: record.report.verdict,
          provenance: {
            kind: 'observed' as const,
            tree: record.tree,
            sourceKind: 'verification_report' as const,
            sourceId: record.verificationId,
            recordedAt: record.report.endedAt,
          },
        }
      : { verdict: 'not_run' as const, provenance: notRun };
  const report = latest(headTree);
  const base = side(latest(baseTree));
  const head = side(report);
  return {
    kind: 'checks_compare',
    provenance: head.provenance,
    rows: report
      ? [
          {
            name: report.name,
            commandId: report.commandId,
            base,
            head,
            change:
              base.verdict === 'not_run'
                ? 'only_on_head'
                : base.verdict === head.verdict
                  ? 'unchanged'
                  : head.verdict === 'pass'
                    ? 'fixed'
                    : head.verdict === 'fail'
                      ? 'newly_failing'
                      : 'comparison_unavailable',
          },
        ]
      : [],
  };
}

export const redirectExample =
  "export const logout = () => ({ session: null, redirect: '/login' });\n";

export function demoBrief({
  locale,
  sessionId,
  baseTree,
  headTree,
  files,
  login,
  run,
  reports = [],
}: {
  locale: string;
  sessionId: string;
  baseTree: string;
  headTree: string;
  files?: FileChangeView[];
  login?: 'fix' | 'redirect' | undefined;
  run?: BriefPresentation['run'];
  reports?: VerificationResultView[];
}): ProofBriefView & { details: ProofBriefDetails } {
  const t = copy[locale === 'ko' ? 'ko' : 'en'];
  const redirect = login === 'redirect';
  const path = loginFix.path;
  const before = { line: 1, text: loginBug.trimEnd() };
  const after = { line: 1, text: (redirect ? redirectExample : loginFix.text).trimEnd() };
  const diagram: DiagramDiffBlock = {
    kind: 'diagram_diff',
    view: 'flow',
    provenance: { kind: 'agent_summary' },
    title: t.title,
    explanation: redirect ? t.redirect : t.summary,
    impact: redirect ? t.next : t.impact,
    nodes: [
      { nodeId: 'logout', change: 'unchanged', label: t.signOut },
      { nodeId: 'session', change: 'changed', beforeLabel: t.before, label: t.after },
      ...(redirect ? [{ nodeId: 'login', change: 'added' as const, label: t.open }] : []),
      { nodeId: 'result', change: 'changed', beforeLabel: t.failed, label: t.passed },
    ],
    edges: [
      { from: 'logout', to: 'session' },
      ...(redirect
        ? [
            { from: 'session', to: 'result', change: 'removed' as const },
            { from: 'session', to: 'login', change: 'added' as const },
            { from: 'login', to: 'result', change: 'added' as const },
          ]
        : [{ from: 'session', to: 'result' }]),
    ],
    fileBindings: [
      { nodeId: 'session', path, line: 1, side: 'base' },
      { nodeId: 'session', path, line: 1, side: 'head' },
      ...(redirect ? [{ nodeId: 'login', path, line: 1, side: 'head' as const }] : []),
    ],
  };
  return {
    sessionId,
    baseTree,
    headTree,
    latestVerdict: null,
    overallProvenance: login ? diagram.provenance : notRun,
    criteriaMatrix: {
      kind: 'criteria_matrix',
      rows: [],
      unlinkedChecks: [],
      latestVerdict: null,
      provenance: notRun,
    },
    checksCompare: checksFor(baseTree, headTree, reports),
    visualCompare: {
      kind: 'visual_compare',
      pairs: [],
      provenance: { kind: 'unavailable', reason: 'scenario_not_configured' },
    },
    extraBlocks: login ? [diagram] : [],
    details: {
      workingHead: null,
      reports,
      scenarios: [],
      ...(files ? { files } : {}),
      presentation: {
        provisional: false,
        ...(run ? { run } : {}),
        excerpts: login ? [{ path, before: [before], after: [after], partial: false }] : [],
        sources: login
          ? [
              { path, side: 'base', ...before },
              { path, side: 'head', ...after },
            ]
          : [],
      },
    },
  };
}

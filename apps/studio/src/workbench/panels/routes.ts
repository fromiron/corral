import { type CompareReturnEnvelope, ResourcePath } from '@corral/contracts';
import { BROWSER_ID, prTab, relativePath } from '../panel/tabs.ts';
import { comparisonReturn } from '../traceInspection.ts';
import { type PanelDescriptor, SESSION_PANELS, type SessionPanel } from './registry.ts';

export interface RunDetailSearch {
  followRun?: true | undefined;
  compare?: CompareReturnEnvelope | undefined;
  atSeq?: number | undefined;
  execution?: string | undefined;
  artifact?: string | undefined;
  view?: 'results' | 'run' | undefined;
  result?: string | undefined;
  event?: string | undefined;
  /**
   * An explicit request to answer this run (the conversation's notice, the waiting run control,
   * a notification): the run page opens its response area and consumes the request once.
   */
  respond?: true | undefined;
}
export type PrView = 'brief' | 'summary' | 'timeline' | 'code';
export interface SessionSearch extends RunDetailSearch, ReviewSearch {
  review?: true | undefined;
  brief?: true | undefined;
  message?: string | undefined;
  delegationRun?: string | undefined;
  delegationTask?: string | undefined;
  compose?: true | undefined;
  panel?: SessionPanel | undefined;
  repository?: string | undefined;
  pr?: number | undefined;
  prView?: PrView | undefined;
  prFile?: string | undefined;
  run?: string | undefined;
  terminal?: string | undefined;
  /** With `panel=document`: the file is in the project's source folder, not the Paddock. */
  target?: 'original' | undefined;
  /** With `panel=graph`: the team. */
  corral?: string | undefined;
  /** With `panel=browser`: the browser tab's ID, never the page's address. */
  browser?: string | undefined;
  merge?: string | undefined;
  trace?: true | undefined;
  card?: string | undefined;
  item?: string | undefined;
}
export interface ReviewSearch {
  compare?: CompareReturnEnvelope | undefined;
  scope?: 'session' | 'review' | 'run' | 'call' | 'runs' | 'git';
  runId?: string;
  toolCallId?: string;
  otherRunId?: string;
  file?: string;
}
export interface EditorSearch {
  fromRun?: string;
  fromVersion?: string;
  fromSession?: string;
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

const sequence = (value: unknown): number | undefined => {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value)
        ? Number(value)
        : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
};

export function validateSessionSearch(search: Record<string, unknown>): SessionSearch {
  const out: SessionSearch = {};
  const atSeq = sequence(search.atSeq);
  if (atSeq !== undefined) out.atSeq = atSeq;
  if (SESSION_PANELS.includes(search.panel as SessionPanel))
    out.panel = search.panel as SessionPanel;
  if (out.panel === 'pr') {
    const tab = prTab(search.repository, sequence(search.pr));
    if (!tab) delete out.panel;
    else {
      out.repository = tab.repository;
      out.pr = tab.number;
      const view = search.prView;
      if (view === 'brief' || view === 'summary' || view === 'timeline' || view === 'code')
        out.prView = view;
      if (
        view === 'code' &&
        relativePath(search.prFile) &&
        ResourcePath.safeParse(search.prFile).success
      )
        out.prFile = search.prFile;
    }
  }
  if (out.panel === 'terminal' && text(search.terminal)) out.terminal = text(search.terminal);
  if (out.panel === 'document' && relativePath(search.file)) {
    out.file = search.file;
    if (search.target === 'original') out.target = 'original';
  }
  if (out.panel === 'graph' && text(search.corral)) out.corral = text(search.corral);
  if (out.panel === 'git' && text(search.merge)) out.merge = text(search.merge);
  if (
    out.panel === 'browser' &&
    typeof search.browser === 'string' &&
    BROWSER_ID.test(search.browser)
  )
    out.browser = search.browser;
  if (out.panel === 'run' && search.respond === true) out.respond = true;
  if (out.panel === 'run' && search.trace === true) {
    out.trace = true;
    Object.assign(out, comparisonReturn(search.compare));
  }
  if (text(search.delegationRun) && text(search.delegationTask)) {
    out.delegationRun = text(search.delegationRun);
    out.delegationTask = text(search.delegationTask);
  }
  if (search.view === 'results' || search.view === 'run') out.view = search.view;
  for (const key of [
    'run',
    'execution',
    'artifact',
    'result',
    'event',
    'message',
    'card',
    'item',
  ] as const) {
    const value = text(search[key]);
    if (value) out[key] = value;
  }
  if (
    out.panel === 'run' &&
    search.followRun === true &&
    out.atSeq === undefined &&
    !out.compare &&
    !out.respond
  )
    out.followRun = true;
  if (out.panel === 'changes' && search.review === true) {
    out.review = true;
    Object.assign(out, validateReviewSearch(search));
  } else if (out.panel === 'changes' && search.brief === true) out.brief = true;
  if (out.brief || out.panel === 'checks') Object.assign(out, comparisonReturn(search.compare));
  // `panel` wins over `compose` (features/session-panel.md 주소와 기억).
  if (search.compose === true && !out.panel) out.compose = true;
  return out;
}

export function validateRunSearch(search: Record<string, unknown>): RunDetailSearch {
  const atSeq = sequence(search.atSeq);
  return {
    ...(atSeq !== undefined ? { atSeq } : {}),
    ...(typeof search.execution === 'string' ? { execution: search.execution } : {}),
    ...(typeof search.artifact === 'string' ? { artifact: search.artifact } : {}),
    ...(search.view === 'results' || search.view === 'run' ? { view: search.view } : {}),
    ...(typeof search.result === 'string' ? { result: search.result } : {}),
    ...(typeof search.event === 'string' && search.event ? { event: search.event } : {}),
    ...(search.respond === true ? { respond: true as const } : {}),
  };
}

export function validateReviewSearch(search: Record<string, unknown>): ReviewSearch {
  return {
    ...comparisonReturn(search.compare),
    ...(search.scope === 'session' ||
    search.scope === 'review' ||
    search.scope === 'run' ||
    search.scope === 'call' ||
    search.scope === 'runs' ||
    search.scope === 'git'
      ? { scope: search.scope }
      : {}),
    ...(typeof search.runId === 'string' ? { runId: search.runId } : {}),
    ...(typeof search.toolCallId === 'string' ? { toolCallId: search.toolCallId } : {}),
    ...(typeof search.otherRunId === 'string' ? { otherRunId: search.otherRunId } : {}),
    ...(typeof search.file === 'string' ? { file: search.file } : {}),
  };
}

/**
 * A session run's own address opens its session's run history on the same run, keeping the
 * view, the result or artifact being read and the inspected execution.
 */
export function runSessionSearch(runId: string, search: RunDetailSearch): SessionSearch {
  return validateSessionSearch({
    panel: 'run',
    run: runId,
    ...validateRunSearch({ ...search }),
  });
}

/** Legacy review links select the same Changes view as in-session review. */
export function reviewSessionSearch(search: ReviewSearch): SessionSearch {
  return search.scope === 'git'
    ? { panel: 'git' }
    : { panel: 'changes', review: true, ...validateReviewSearch({ ...search }) };
}

export function validateEditorSearch(search: Record<string, unknown>): EditorSearch {
  return {
    ...(typeof search.fromRun === 'string' && typeof search.fromVersion === 'string'
      ? { fromRun: search.fromRun, fromVersion: search.fromVersion }
      : {}),
    ...(typeof search.fromSession === 'string' &&
    /^session_[A-Za-z0-9_-]+$/.test(search.fromSession)
      ? { fromSession: search.fromSession }
      : {}),
  };
}

export function patchSessionSearch(
  current: SessionSearch,
  patch: Partial<SessionSearch>,
): SessionSearch {
  return validateSessionSearch({
    ...current,
    // Only the change that asks to respond carries the request.
    respond: undefined,
    ...('run' in patch && patch.run !== current.run
      ? {
          execution: undefined,
          artifact: undefined,
          result: undefined,
          view: undefined,
          atSeq: undefined,
          event: undefined,
        }
      : {}),
    ...patch,
    ...('panel' in patch && patch.panel !== 'run'
      ? { atSeq: undefined, event: undefined, trace: undefined }
      : {}),
    ...(patch.panel !== undefined ? { compose: undefined } : {}),
    ...(patch.view === 'results' ? { artifact: undefined } : {}),
  });
}

export function sessionPanelDescriptor(
  projectId: string,
  sessionId: string,
  panel: SessionPanel | undefined,
  runId?: string | null,
): PanelDescriptor | null {
  if (!panel) return null;
  if (panel === 'run') return runId ? { kind: 'run', runId } : null;
  // Terminals and running commands are keyed by their own owners, not by the pane.
  if (
    panel === 'terminal' ||
    panel === 'tools' ||
    panel === 'preview' ||
    panel === 'document' ||
    panel === 'graph' ||
    panel === 'pr' ||
    panel === 'browser' ||
    panel === 'plan'
  )
    return null;
  return { kind: panel, projectId, sessionId };
}

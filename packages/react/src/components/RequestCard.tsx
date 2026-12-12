import { createContext, type ReactNode, type Ref, useContext } from 'react';
import { useStore } from 'zustand';
import type { RunSessionStore } from '../run/session.ts';
import { RowAction } from './FirstRow.tsx';
import { AgentStatusIcon, fontWeights, SizeScope } from './index.ts';

/**
 * The one card grammar of a waiting request (an approval, a question, an extension prompt), on the
 * kit's `AgentCard`: a head row of the waiting icon and the title with who asks under it, a body
 * indented to the title, and a foot row of the answers at its end, above a rule.
 */
export const requestCard = {
  head: 'flex items-start gap-2.5 px-4 pt-3.5 pr-3.5',
  body: 'flex min-w-0 flex-col gap-2 py-3 pr-4 pl-10',
  foot: 'flex flex-wrap items-center justify-end gap-2 border-t border-border px-4 pt-3 pb-4',
} as const;

/** The head row: the waiting icon, the title, who asks; `aside` is a secondary control at its end. */
export function RequestCardHead({
  title,
  titleId,
  titleRef,
  owner,
  aside,
  action,
}: {
  title: ReactNode;
  titleId?: string;
  /** The title takes focus when a stepped request moves to another step. */
  titleRef?: Ref<HTMLParagraphElement>;
  owner?: ReactNode;
  aside?: ReactNode;
  /** A control of the host's frame (see `RowAction`). */
  action?: ReactNode;
}) {
  const run = useContext(RequestRunContext);
  return (
    <div data-request-head className={requestCard.head}>
      <RowAction action={action} />
      <AgentStatusIcon status="waiting" size={14} className="mt-0.5 self-start" />
      <div className="grid min-w-0 flex-1">
        <p
          ref={titleRef}
          id={titleId}
          tabIndex={titleRef ? -1 : undefined}
          className="text-body text-foreground outline-none [overflow-wrap:anywhere]"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {title}
        </p>
        {run || owner ? (
          <span data-request-owner className="flex min-w-0 text-muted-foreground">
            {run ? <span className="shrink-0">{run.name}</span> : null}
            {run?.request ? (
              <span data-request-of-run className="min-w-0 shrink-[1000] truncate whitespace-pre">
                {` · ${run.request}`}
              </span>
            ) : null}
            {owner ? (
              <span className="min-w-0 truncate whitespace-pre">
                {run ? ' · ' : ''}
                {owner}
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
      {aside ? <span className="-my-1 flex shrink-0">{aside}</span> : null}
    </div>
  );
}

/**
 * The run a response place names on each of its cards, when it holds several runs' requests (a
 * conversation's tray with two runs waiting): "Run #2", and the first line of what started it.
 */
export interface RequestRun {
  name: string;
  request: string | null;
}
export const RequestPageContext = createContext<{
  id: string;
  kind: 'question' | 'extension' | 'approval' | 'recover';
  held?: boolean;
} | null>(null);

export const RequestRunContext = createContext<RequestRun | null>(null);

export function clipToCodePoints(text: string, longest: number) {
  const points = Array.from(text);
  return points.length > longest ? `${points.slice(0, longest).join('')}…` : text;
}

/**
 * Inside a response area its host names (Needs you, a run record, the tray's per-run area): the
 * sections within add no name of their own, so a screen reader hears the area's name once and
 * each card by its own title.
 */
export const RequestAreaContext = createContext(false);

/**
 * Who a request comes from, as its card's head names it after the run: the role (the agent node)
 * where the run has more than one, or where the response place holds several runs' requests.
 * A lone conversation run's request names nobody: the run's row already says whose it is.
 */
export function useRequestOwner(session: RunSessionStore) {
  const run = useContext(RequestRunContext);
  const nodes = useStore(session, (s) => s.definition?.nodes);
  const executions = useStore(session, (s) => s.projection?.executions);
  // The roles the run schedules, or more where its callable ones (a conversation's helper) ran.
  // An advisor watches from outside the flow and is not one of them.
  const scheduled =
    nodes?.filter(
      (node) =>
        node.type === 'agent' && node.invocation !== 'callable' && node.invocation !== 'observer',
    ).length ?? 0;
  const ran = new Set(
    Object.values(executions ?? {}).flatMap((execution) =>
      execution.advisor ? [] : [execution.nodeId],
    ),
  ).size;
  const roles = Math.max(scheduled, ran);
  return ({ executionId, nodeId }: { executionId?: string | null; nodeId?: string | null }) => {
    const id = nodeId ?? (executionId ? executions?.[executionId]?.nodeId : undefined);
    const role = id ? (nodes?.find((node) => node.id === id)?.label ?? id) : null;
    return run || roles > 1 ? role : null;
  };
}

/** The foot row: the answers at its end, compact at every density as the approval's decisions are. */
export function RequestCardFoot({ children }: { children: ReactNode }) {
  return (
    <div data-request-foot className={requestCard.foot}>
      <SizeScope size="compact">{children}</SizeScope>
    </div>
  );
}

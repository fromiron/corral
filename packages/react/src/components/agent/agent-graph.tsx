'use client';

import { motion, useReducedMotion } from 'motion/react';
import { type MouseEventHandler, type ReactElement, type ReactNode, useId } from 'react';
import { ChevronDown, Diamond, ExternalLink, Repeat2 } from '../../icons.ts';
import { focusRing } from '../../lib/focus.ts';
import { fontWeights } from '../../lib/font-weight.ts';
import { useShape } from '../../lib/shape-context.tsx';
import { loop, spring } from '../../lib/springs.ts';
import { cn } from '../../lib/utils.ts';
import {
  type AgentMark,
  type AgentStatus,
  AgentStatusIcon,
  resolveMark,
  toneColor,
} from './agent-primitives.tsx';

export interface AgentGraphNodeProps {
  name: string;
  model?: string;
  logo?: AgentMark;
  tone?: 'amber' | 'purple' | 'blue';
  summary?: string;
  compact?: boolean;
  incoming?: boolean;
  outgoing?: boolean;
  status: AgentStatus;
  statusLabel: string;
  detail?: string;
  label: string;
  description?: string;
  selected?: boolean;
  dimmed?: boolean;
  onClick?: MouseEventHandler<HTMLButtonElement>;
  /** Compose the native button with a kit trigger without adding another focus target. */
  renderTrigger?: (button: ReactElement) => ReactNode;
}

/** The source AgentGraph tile, separated from its fixed stage and popup for host composition. */
export function AgentGraphNode({
  name,
  model,
  logo,
  tone,
  status,
  statusLabel,
  detail,
  label,
  description,
  summary,
  incoming,
  outgoing,
  compact,
  selected = false,
  dimmed = false,
  onClick,
  renderTrigger,
}: AgentGraphNodeProps) {
  const reduce = useReducedMotion() ?? false;
  const shape = useShape();
  const descriptionId = useId();
  const Mark = resolveMark(logo);
  const port = cn(
    'pointer-events-none absolute left-1/2 grid size-4 -translate-x-1/2 place-items-center border border-border bg-card text-muted-foreground',
    shape.chip,
  );
  const button = (
    <motion.button
      type="button"
      data-compact={compact ? '' : undefined}
      className={cn(
        'group relative flex size-full cursor-pointer flex-col border border-border text-left text-foreground transition-colors hover:border-foreground/35',
        shape.bg,
        focusRing,
        selected && 'border-emphasis/55',
        status === 'failed' && 'border-destructive/60',
      )}
      style={{ backgroundColor: 'var(--agent-surface,var(--card))' }}
      whileHover={reduce ? undefined : { scale: 1.008 }}
      transition={reduce ? { duration: 0 } : spring.fast}
      aria-label={label}
      aria-describedby={description ? descriptionId : undefined}
      aria-pressed={selected}
      title={label}
      onClick={onClick}
    >
      {incoming ? (
        <span aria-hidden className={cn(port, 'top-0 -translate-y-1/2')}>
          <ChevronDown size={11} />
        </span>
      ) : null}
      <span className="flex size-full min-w-0 flex-col px-4 py-3.5 [zoom:var(--agent-reading-scale)] group-data-[compact]:px-2.5 group-data-[compact]:py-2">
        <span className="flex w-full items-center gap-2.5 group-data-[compact]:gap-1.5">
          <ChevronDown
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[popup-open]:rotate-180 motion-reduce:transition-none"
          />
          <span
            className="min-w-0 flex-1 truncate text-subtitle"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {name}
          </span>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 text-caption',
              status === 'failed' ? 'text-destructive' : 'text-muted-foreground',
            )}
          >
            <span className="relative grid size-3.5 place-items-center">
              {status === 'waiting' || status === 'running' ? (
                <motion.span
                  className="absolute -inset-0.5 rounded-full"
                  aria-hidden
                  style={{
                    background: `color-mix(in srgb, var(${status === 'waiting' ? '--warning' : '--emphasis'}) 24%, transparent)`,
                  }}
                  initial={false}
                  animate={
                    reduce ? { opacity: 0.6 } : { scale: [1, 1.25, 1], opacity: [0.7, 0.2, 0.7] }
                  }
                  transition={reduce ? { duration: 0 } : loop.breathe}
                />
              ) : null}
              <AgentStatusIcon size={14} status={status} colored={status !== 'done'} />
            </span>
            {statusLabel}
          </span>
        </span>
        {summary ? (
          <span className="mt-2 line-clamp-2 group-data-[compact]:mt-1 group-data-[compact]:line-clamp-1 text-caption text-muted-foreground break-keep">
            {summary}
          </span>
        ) : null}
        <span className="mt-auto flex w-full items-center justify-between gap-3 group-data-[compact]:gap-1">
          {model ? (
            <span
              className="flex min-w-0 items-center gap-1.5 text-body"
              style={{ fontVariationSettings: fontWeights.semibold }}
            >
              <span aria-hidden className={cn('shrink-0', dimmed && 'opacity-50')}>
                {Mark ? (
                  <Mark size={14} />
                ) : (
                  <Diamond
                    size={14}
                    fill="currentColor"
                    strokeWidth={1.5}
                    style={{ color: toneColor(tone ?? 'amber') }}
                  />
                )}
              </span>
              <span className="truncate">{model}</span>
            </span>
          ) : null}
          <span
            className="ml-auto inline-flex min-w-0 max-w-[58%] items-center gap-1.5 text-caption"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {detail ? <span className="truncate">{detail}</span> : null}
            <ExternalLink
              aria-hidden
              size={13}
              className="shrink-0 text-muted-foreground group-hover:text-foreground"
            />
          </span>
        </span>
      </span>
      {outgoing ? (
        <span aria-hidden className={cn(port, 'bottom-0 translate-y-1/2')}>
          <Repeat2 size={12} />
        </span>
      ) : null}
    </motion.button>
  );
  return (
    <>
      {renderTrigger ? renderTrigger(button) : button}
      {description ? (
        <span id={descriptionId} className="sr-only">
          {description}
        </span>
      ) : null}
    </>
  );
}

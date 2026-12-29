import { useMemo } from 'react';
import { type DiffLine, diffLines } from '../artifacts/diff.ts';
import { cn } from '../lib/utils.ts';

const SIGN = { added: '+ ', removed: '- ', same: '  ' } as const;
const TAG = { added: 'ins', removed: 'del', same: 'span' } as const;

function nearChanges(lines: readonly DiffLine[], context: number): (DiffLine | null)[] {
  const changed = lines.flatMap((line, index) => (line.kind === 'same' ? [] : [index]));
  if (!changed.length) return [...lines];
  const shown = lines.map(
    (_, index) => changed.some((at) => Math.abs(at - index) <= context) || null,
  );
  return lines.flatMap((line, index) =>
    shown[index] ? [line] : shown[index - 1] || index === 0 ? [null] : [],
  );
}

export function LineDiff({
  before,
  after,
  context = Number.POSITIVE_INFINITY,
  className,
  ...rest
}: {
  before: string;
  after: string;
  context?: number;
  className?: string;
  'data-testid'?: string;
}) {
  const lines = useMemo(
    () =>
      nearChanges(
        diffLines(before, after).filter(
          ({ kind, text }) =>
            text || !((kind === 'added' && !after) || (kind === 'removed' && !before)),
        ),
        context,
      ),
    [before, after, context],
  );
  return (
    <pre
      className={cn('whitespace-pre-wrap break-words font-mono text-caption', className)}
      {...rest}
    >
      {lines.map((line, index) => {
        const key = `${index}:${line?.kind}`;
        if (!line)
          return (
            <span key={key} data-diff="gap" className="block text-muted-foreground">
              ⋯
            </span>
          );
        const Tag = TAG[line.kind];
        return (
          <Tag
            key={key}
            data-diff={line.kind}
            className={cn(
              'block no-underline',
              line.kind === 'added' && 'bg-success/15',
              line.kind === 'removed' && 'bg-destructive/15',
            )}
          >
            {SIGN[line.kind]}
            {line.text}
          </Tag>
        );
      })}
    </pre>
  );
}

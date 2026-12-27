import { cn, DisclosureChevron, focusRingInset } from '@corral/react/components';
import { createContext, type ReactNode, useContext, useId, useState } from 'react';

const InEvidenceRow = createContext(false);

export const useInEvidenceRow = () => useContext(InEvidenceRow);

export type EvidenceTone = 'quiet' | 'pass' | 'warn' | 'fail';

const TONES: Record<EvidenceTone, string> = {
  quiet: 'text-muted-foreground',
  pass: 'text-success',
  warn: 'text-warning',
  fail: 'text-destructive',
};

export function EvidenceRow({
  name,
  icon,
  title,
  result,
  tone = 'quiet',
  opened,
  children,
}: {
  name: string;
  icon: ReactNode;
  title: ReactNode;
  result: ReactNode;
  tone?: EvidenceTone;
  opened?: number | undefined;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(opened !== undefined);
  const [read, setRead] = useState(open);
  const [at, setAt] = useState(opened);
  if (opened !== at) {
    setAt(opened);
    if (opened !== undefined) setOpen(true);
  }
  if (open && !read) setRead(true);
  return (
    <div data-evidence={name} className="min-w-0">
      <h4 className="m-0">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className={cn(
            'flex min-h-9 w-full cursor-pointer items-center gap-2.5 px-3 py-1.5 text-left hover:bg-hover pointer-coarse:min-h-11',
            focusRingInset,
          )}
        >
          <span aria-hidden className={cn('shrink-0 [&_svg]:size-3.5', TONES[tone])}>
            {icon}
          </span>
          <span className="max-w-[60%] shrink-0 truncate text-body text-foreground">{title}</span>
          <span
            className={cn(
              'min-w-0 flex-1 text-balance text-right text-caption wrap-anywhere',
              TONES[tone],
            )}
          >
            {result}
          </span>
          <DisclosureChevron open={open} size={12} className="shrink-0 text-muted-foreground" />
        </button>
      </h4>
      <div id={id} hidden={!open} className="min-w-0 px-3 pt-1 pb-4">
        {read ? <InEvidenceRow value>{children}</InEvidenceRow> : null}
      </div>
    </div>
  );
}

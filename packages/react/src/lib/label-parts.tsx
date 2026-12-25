import { Children, Fragment, isValidElement, type ReactNode } from 'react';

export function labelParts(label: ReactNode): ReactNode[] {
  const parts: ReactNode[] = [];
  let run: ReactNode[] = [];
  const closeRun = () => {
    if (run.length === 0) return;
    parts.push(
      <span key={`text-${parts.length}`} className="trim-label">
        {run}
      </span>,
    );
    run = [];
  };
  for (const child of Children.toArray(label)) {
    if (!isValidElement<{ children?: ReactNode }>(child)) {
      run.push(child);
      continue;
    }
    closeRun();
    parts.push(
      child.type === Fragment ? (
        <Fragment key={child.key}>{labelParts(child.props.children)}</Fragment>
      ) : (
        child
      ),
    );
  }
  closeRun();
  return parts;
}

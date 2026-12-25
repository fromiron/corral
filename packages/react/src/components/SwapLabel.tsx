export function SwapLabel({ labels, shown }: { labels: readonly string[]; shown: number }) {
  return (
    <span className="grid">
      {labels.map((label, index) => (
        <span
          key={label}
          aria-hidden={index !== shown || undefined}
          className={`col-start-1 row-start-1 trim-label ${index === shown ? '' : 'invisible'}`}
        >
          {label}
        </span>
      ))}
    </span>
  );
}

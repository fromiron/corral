import { ColorTile } from '@corral/react/components';
import type {
  AnnotateHoverDetail,
  AnnotateRect,
  AnnotateSides,
} from '../../../desktop/src/annotate-bridge.ts';
import { NARROW } from './geometry.ts';

function inset(box: AnnotateRect, [top, right, bottom, left]: AnnotateSides, scale: number) {
  return {
    x: box.x + left * scale,
    y: box.y + top * scale,
    width: Math.max(0, box.width - (left + right) * scale),
    height: Math.max(0, box.height - (top + bottom) * scale),
  };
}

function rectangle({ x, y, width, height }: AnnotateRect) {
  return `M${x} ${y}h${width}v${height}h${-width}Z`;
}

function edges({ x, y, width, height }: AnnotateRect, [top, right, bottom, left]: AnnotateSides) {
  return [
    top && `M${x} ${y}h${width}`,
    right && `M${x + width} ${y}v${height}`,
    bottom && `M${x} ${y + height}h${width}`,
    left && `M${x} ${y}v${height}`,
  ]
    .filter(Boolean)
    .join(' ');
}

export function BoxBands({ box, detail }: { box: AnnotateRect; detail: AnnotateHoverDetail }) {
  const { bands, scale, margin, border, padding } = detail;
  if (!bands || margin.some((n) => n < 0)) return null;
  const hasMargin = margin.some(Boolean);
  const hasPadding = padding.some(Boolean);
  if (!hasMargin && !hasPadding) return null;
  const outer = inset(box, margin, -scale);
  const inner = inset(box, border, scale);
  const content = inset(inner, padding, scale);
  return (
    <svg
      data-annotate="bands"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 size-full overflow-hidden"
      fill="none"
      strokeWidth={1}
    >
      {hasMargin && (
        <>
          <path
            d={rectangle(outer) + rectangle(box)}
            fillRule="evenodd"
            fill="var(--hue-amber)"
            fillOpacity={0.2}
            className="forced-colors:fill-none"
          />
          <path
            d={edges(outer, margin)}
            stroke="var(--hue-amber)"
            strokeDasharray="4 3"
            className="forced-colors:stroke-[CanvasText]"
          />
        </>
      )}
      {hasPadding && (
        <>
          <path
            d={rectangle(inner) + rectangle(content)}
            fillRule="evenodd"
            fill="var(--hue-green)"
            fillOpacity={0.2}
            className="forced-colors:fill-none"
          />
          <path
            d={edges(content, padding)}
            stroke="var(--hue-green)"
            className="forced-colors:stroke-[CanvasText]"
          />
        </>
      )}
    </svg>
  );
}

function shorthand([a, b, c, d]: AnnotateSides, unit = '') {
  const values = b !== d ? [a, b, c, d] : a !== c ? [a, b, c] : a !== b ? [a, b] : [a];
  return values.map((n) => (n ? n + unit : '0')).join(' ');
}

function middle(label: string, limit: number) {
  const chars = Array.from(label);
  if (chars.length <= limit) return label;
  const cut = Math.floor(limit / 2);
  return `${chars.slice(0, cut).join('')}…${chars.slice(1 + cut - limit).join('')}`;
}

function Measurements({
  detail,
  limit,
  narrow,
}: {
  detail: AnnotateHoverDetail;
  limit: number;
  narrow: boolean;
}) {
  const { margin, border, padding, fontSize, lineHeight, fontWeight, radius, tokens } = detail;
  const names = (room: number) => (value: string) => {
    const name = tokens[value];
    if (!name || !/^--[\w-]{1,98}$/.test(name) || name.length + 3 > room) return '';
    room -= name.length + 3;
    return ` = ${name}`;
  };
  const row = (format: (equal: (value: string) => string) => string) => {
    const base = format(() => '');
    return base.length < limit ? format(names(limit - base.length)) : base;
  };
  const spacing = row((equal) => {
    const space = (name: string, values: AnnotateSides) => {
      if (!values.some(Boolean)) return '';
      const text = shorthand(values);
      return `${name} ${text}${equal(`${text}px`)}`;
    };
    return [space('margin', margin), space('border', border), space('padding', padding)]
      .filter(Boolean)
      .join(' · ');
  });
  const type =
    !narrow &&
    row((equal) => {
      const length = (n: number) => `${n}px${equal(`${n}px`)}`;
      const corners = radius?.some(Boolean) ? shorthand(radius, 'px') : '';
      return [
        fontSize && (fontSize !== 16 || lineHeight || tokens[`${fontSize}px`])
          ? length(fontSize) + (lineHeight ? ` / ${length(lineHeight)}` : '')
          : '',
        fontWeight && fontWeight !== 400 ? String(fontWeight) : '',
        corners ? `radius ${corners}${equal(corners)}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
    });
  const colors = narrow
    ? []
    : [
        ['color', detail.color],
        ['background', detail.background],
      ].flatMap(([name, hex]) =>
        hex &&
        /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/.test(hex) &&
        !(hex.length === 9 && hex.endsWith('00'))
          ? [{ name, hex, text: `${name} ${hex}` }]
          : [],
      );
  const equal = names(limit - colors.reduce((used, item) => used + item.text.length + 3, 0));
  return (
    <>
      {spacing && <span className="block truncate px-1.5">{spacing}</span>}
      {type && <span className="block truncate px-1.5">{type}</span>}
      {colors.length > 0 && (
        <span className="flex items-center gap-1 overflow-hidden px-1.5">
          {colors.map(({ name, hex, text }) => (
            <span key={name} className="flex shrink-0 items-center gap-1">
              <ColorTile color={hex} size={10} className="border border-foreground/30" />
              {text}
              {equal(hex)}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

export function HoverCard({
  label,
  width,
  detail,
}: {
  label: string;
  width: number;
  detail: AnnotateHoverDetail | null;
}) {
  const limit = Math.max(8, Math.floor((Math.min(width, 280) - 12) / 7));
  return (
    <>
      <span className="block truncate bg-emphasis px-1.5 py-0.5 text-background forced-colors:bg-[Canvas] forced-colors:text-[CanvasText]">
        {middle(label, limit)}
      </span>
      {detail && <Measurements detail={detail} limit={limit} narrow={width < NARROW} />}
    </>
  );
}

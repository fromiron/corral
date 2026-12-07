import { resolvedThemeColors } from '../../lib/theme-colors.ts';

export interface DiagramRenderConfig {
  startOnLoad: false;
  securityLevel: 'strict';
  htmlLabels: false;
  look: 'classic';
  theme: 'base';
  darkMode: boolean;
  fontFamily: string;
  themeVariables: Record<string, string>;
  themeCSS: string;
  flowchart: { useMaxWidth: true };
}

export type DiagramRenderer = (
  definition: string,
  config: DiagramRenderConfig,
  id: string,
) => Promise<string>;

const TOKENS = [
  'card',
  'surface-2',
  'foreground',
  'muted-foreground',
  'border',
  'emphasis',
  'success',
  'destructive',
] as const;
type Colors = Record<(typeof TOKENS)[number], string>;

const channels = (hex: string) =>
  [1, 3, 5, 7].map((at) => Number.parseInt(hex.slice(at, at + 2) || 'ff', 16));

export function opaque(color: string, under: string) {
  const [r = 0, g = 0, b = 0, a = 255] = channels(color);
  const [br = 0, bg = 0, bb = 0] = channels(under);
  const mix = (top: number, bottom: number) =>
    Math.round((top * a + bottom * (255 - a)) / 255)
      .toString(16)
      .padStart(2, '0');
  return `#${mix(r, br)}${mix(g, bg)}${mix(b, bb)}`;
}

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = channels(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
};

const SHAPES = ['rect', 'polygon', 'path', 'circle', 'ellipse'];
const shapes = (change: string) => SHAPES.map((shape) => `.node.${change} ${shape}`).join(', ');

export function diagramConfig(raw: Colors, fontFamily: string): DiagramRenderConfig {
  const colors = Object.fromEntries(
    Object.entries(raw).map(([name, value]) => [name, opaque(value, raw.card)]),
  ) as Colors;
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    look: 'classic',
    theme: 'base',
    darkMode: luminance(colors.card) < 0.5,
    fontFamily,
    themeVariables: {
      fontFamily,
      fontSize: '13px',
      background: colors.card,
      primaryColor: colors.card,
      secondaryColor: colors.card,
      tertiaryColor: colors.card,
      mainBkg: colors.card,
      primaryTextColor: colors.foreground,
      textColor: colors.foreground,
      nodeTextColor: colors.foreground,
      primaryBorderColor: colors.border,
      nodeBorder: colors.border,
      lineColor: colors['muted-foreground'],
      clusterBkg: colors['surface-2'],
      clusterBorder: colors.border,
      edgeLabelBackground: colors.card,
    },
    themeCSS: [
      '.node rect { rx: 8px; ry: 8px; }',
      '.flowchart-link { stroke-width: 1px; shape-rendering: crispEdges; }',
      `${shapes('added')} { stroke: ${colors.success}; stroke-width: 2px; }`,
      `${shapes('changed')} { stroke: ${colors.emphasis}; stroke-width: 2px; }`,
      `${shapes('removed')} { stroke: ${colors.destructive}; stroke-width: 1.5px; stroke-dasharray: 4 3; }`,
      `.node.removed text, .node.removed tspan { fill: ${colors['muted-foreground']}; }`,
    ].join('\n'),
    flowchart: { useMaxWidth: true },
  };
}

export function currentDiagramConfig() {
  const font = getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim();
  return diagramConfig(resolvedThemeColors(TOKENS), font || 'sans-serif');
}

let queue: Promise<unknown> = Promise.resolve();

export const renderWithMermaid: DiagramRenderer = (definition, config, id) => {
  const run = queue.then(async () => {
    const { default: mermaid } = await import('mermaid');
    mermaid.initialize(config);
    await mermaid.parse(definition);
    const { svg } = await mermaid.render(id, definition);
    return svg;
  });
  queue = run.catch(() => undefined);
  return run;
};

import type { FileTarget } from './definition.ts';

export interface PreparedSvg {
  svg: SVGSVGElement;
  width: number;
}

export interface TargetBox extends FileTarget {
  left: number;
  top: number;
  width: number;
  height: number;
}

const INERT = 'script, foreignObject, iframe, object, embed, a';

export function prepareSvg(markup: string, summary: string): PreparedSvg | null {
  const parsed = new DOMParser().parseFromString(markup, 'text/html').querySelector('svg');
  if (!parsed) return null;
  for (const element of parsed.querySelectorAll(INERT)) element.remove();
  for (const label of parsed.querySelectorAll('text')) {
    const text = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      node.nodeValue = (node.nodeValue ?? '').replace(/&#(34|35|38|60|62|96);/g, (_, code) =>
        String.fromCharCode(Number(code)),
      );
    }
  }
  for (const element of [parsed, ...parsed.querySelectorAll('*')])
    for (const { name, value } of [...element.attributes]) {
      const lower = name.toLowerCase();
      const outward = (lower === 'href' || lower.endsWith(':href')) && !value.startsWith('#');
      if (lower.startsWith('on') || outward) element.removeAttribute(name);
    }
  const width = Number(
    parsed
      .getAttribute('viewBox')
      ?.trim()
      .split(/[\s,]+/)[2],
  );
  for (const name of ['style', 'width', 'height', 'aria-roledescription'])
    parsed.removeAttribute(name);
  parsed.setAttribute('role', 'img');
  parsed.setAttribute('aria-label', summary);
  const svg = document.importNode(parsed, true) as unknown as SVGSVGElement;
  return { svg, width: Number.isFinite(width) && width > 0 ? width : 0 };
}

function findNode(svg: SVGSVGElement, id: string) {
  const domId = new RegExp(`(^|-)flowchart-${id}-\\d+$`);
  return [...svg.querySelectorAll('g.node')].find(
    (node) => node.getAttribute('data-id') === id || domId.test(node.id),
  );
}

export function measureTargets(svg: SVGSVGElement, targets: readonly FileTarget[]) {
  const frame = svg.getBoundingClientRect();
  if (!frame.width || !frame.height) return null;
  return targets.flatMap((target): TargetBox[] => {
    const node = findNode(svg, target.mermaidId);
    if (!node) return [];
    const box = node.getBoundingClientRect();
    return [
      {
        ...target,
        left: ((box.left - frame.left) / frame.width) * 100,
        top: ((box.top - frame.top) / frame.height) * 100,
        width: (box.width / frame.width) * 100,
        height: (box.height / frame.height) * 100,
      },
    ];
  });
}

export const sameBoxes = (a: readonly TargetBox[] | null, b: readonly TargetBox[] | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.length === b.length &&
    a.every((box, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        box.nodeId === other.nodeId &&
        Math.abs(box.left - other.left) < 0.01 &&
        Math.abs(box.top - other.top) < 0.01 &&
        Math.abs(box.width - other.width) < 0.01 &&
        Math.abs(box.height - other.height) < 0.01
      );
    }));

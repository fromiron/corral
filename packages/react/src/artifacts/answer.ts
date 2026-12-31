import { ProofBriefView } from '@corral/contracts';
import type { VisualBlock } from './charts/VisualBlocks.tsx';

export type AnswerPart =
  | { kind: 'markdown'; text: string }
  | { kind: 'visual'; blocks: VisualBlock[] }
  | { kind: 'unsupportedVisual'; source: string }
  | { kind: 'canvas'; html: string; source: string };

const VISUAL = 'corral-visual';
const CANVAS = 'corral-canvas';
const OPENING = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const Blocks = ProofBriefView.shape.extraBlocks;

interface Fence {
  marker: string;
  info: string;
  indented: boolean;
  lines: string[];
}

const closes = (fence: Fence, line: string) => {
  const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return Boolean(
    match?.[1] && match[1][0] === fence.marker[0] && match[1].length >= fence.marker.length,
  );
};

function visualPart(body: string, lines: string[]): AnswerPart | null {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    return null;
  }
  const parsed = Blocks.safeParse(Array.isArray(value) ? value : [value]);
  if (!parsed.success || parsed.data.length === 0)
    return value && typeof value === 'object'
      ? { kind: 'unsupportedVisual', source: lines.join('\n') }
      : null;
  return {
    kind: 'visual',
    blocks: parsed.data.map((block) => ({ ...block, provenance: { kind: 'agent_summary' } })),
  };
}

function special(fence: Fence): AnswerPart | null {
  if (fence.indented) return null;
  const body = fence.lines.slice(1, -1).join('\n');
  if (fence.info === VISUAL) return visualPart(body, fence.lines);
  if (fence.info === CANVAS && body.trim())
    return { kind: 'canvas', html: body, source: fence.lines.join('\n') };
  return null;
}

export function answerParts(text: string): AnswerPart[] {
  if (!text.includes(VISUAL) && !text.includes(CANVAS)) return [{ kind: 'markdown', text }];
  const parts: AnswerPart[] = [];
  let pending: string[] = [];
  let fence: Fence | null = null;
  const add = (part: AnswerPart) => {
    const between = pending.join('\n');
    const last = parts.at(-1);
    if (part.kind === 'visual' && last?.kind === 'visual' && !between.trim()) {
      last.blocks.push(...part.blocks);
    } else {
      if (between.trim()) parts.push({ kind: 'markdown', text: between });
      parts.push(part);
    }
    pending = [];
  };
  for (const line of text.split('\n')) {
    if (fence) {
      fence.lines.push(line);
      if (!closes(fence, line)) continue;
      const part = special(fence);
      if (part) add(part);
      else pending.push(...fence.lines);
      fence = null;
      continue;
    }
    const opening = OPENING.exec(line);
    const marker = opening?.[1];
    const info = opening?.[2] ?? '';
    if (marker && !(marker.startsWith('`') && info.includes('`'))) {
      fence = {
        marker,
        info: info.trim().split(/\s+/)[0] ?? '',
        indented: line.startsWith(' '),
        lines: [line],
      };
      continue;
    }
    pending.push(line);
  }
  if (fence) pending.push(...fence.lines);
  const rest = pending.join('\n');
  if (rest.trim() || parts.length === 0) parts.push({ kind: 'markdown', text: rest });
  return parts;
}

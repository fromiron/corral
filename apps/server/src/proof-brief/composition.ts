import type {
  BriefComposition,
  BriefPart,
  BriefScreenGap,
  BriefValueRow,
  FileChangeView,
} from '@corral/client';
import type {
  BriefPlan,
  BriefPlanBlock,
  ProofBriefAutoCapture,
  ScreenProposal,
  VisualCapturePair,
} from '@corral/contracts';
import { briefGrid } from '@corral/core';
import type { Plan } from './auto-queue.ts';
import { verifiedBindings } from './extra-block.ts';
import { type briefDiff, excerpt, priority } from './presentation.ts';
import { sameState, screenState } from './screen-plan.ts';

type ReadDiff = ReturnType<typeof briefDiff>;
type Diff = NonNullable<Awaited<ReturnType<ReadDiff>>>;
type Row = Extract<BriefPlanBlock, { kind: 'values' }>['rows'][number];
export type BriefEvidence = {
  screens: ScreenProposal[];
  corrected: NonNullable<Plan['correctedScreens']>;
  pairs: VisualCapturePair[];
  capture: ProofBriefAutoCapture;
  diff: ReadDiff;
};

const word = /[\p{L}\p{N}_]/u;
function positions(line: string, value: string) {
  const found: number[] = [];
  for (let at = line.indexOf(value); at !== -1; at = line.indexOf(value, at + 1)) {
    const left = line.slice(0, at);
    const right = line.slice(at + value.length);
    const joined =
      (word.test(value[0] ?? '') && /[\p{L}\p{N}_]$/u.test(left)) ||
      (word.test(value.at(-1) ?? '') && /^[\p{L}\p{N}_]/u.test(right)) ||
      (/^\d/.test(value) && /(?:\d[.,]|(?:^|[^\p{L}\p{N}_)\]\s])\s*-)$/u.test(left)) ||
      (/\d$/.test(value) && /^[.,]\d/.test(right));
    if (!joined) found.push(at);
  }
  return found;
}

function replaced(old: string, next: string, before: string, after: string) {
  return positions(old, before).some((at) => {
    const prefix = old.slice(0, at);
    const suffix = old.slice(at + before.length);
    return positions(next, after).some((to) => {
      if (next.slice(0, to) !== prefix) return false;
      return word.test(prefix) || next.slice(to + after.length) === suffix;
    });
  });
}

const rangeLines = 60;
function changedLine(diff: Diff, { before, after }: Row) {
  const side = (map: Map<number, string>, start: number, count: number) =>
    Array.from({ length: Math.min(count, rangeLines) }, (_, i) => start + i).flatMap((line) => {
      const text = map.get(line);
      return text === undefined ? [] : [{ line, text }];
    });
  for (const range of diff.ranges) {
    const old = side(diff.base, range.base, range.removed);
    const next = side(diff.head, range.head, range.added);
    if (before && after) {
      if (before === after) return;
      const head = next.find((line) =>
        old.some((was) => replaced(was.text, line.text, before, after)),
      );
      if (head) return { ...head, side: 'head' as const };
      continue;
    }
    const value = after ?? before ?? '';
    const [lines, others] = after ? [next, diff.base] : [old, diff.head];
    if ([...others.values()].some((text) => positions(text, value).length)) continue;
    const found = lines.find(({ text }) => positions(text, value).length);
    if (found) return { ...found, side: after ? ('head' as const) : ('base' as const) };
  }
}

async function valueRow(row: Row, read: ReadDiff): Promise<BriefValueRow> {
  const { label, before, after, path } = row;
  const diff = path ? await read(path) : null;
  const source = diff && changedLine(diff, row);
  return {
    label,
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    ...(path && source
      ? { source: { ...source, path, text: source.text.trim().slice(0, 240) } }
      : {}),
  };
}

const unchanged = ({ stability, previousStateUnavailable, pixelDiffRatio }: VisualCapturePair) =>
  stability !== 'unstable' && !previousStateUnavailable && pixelDiffRatio === 0;

function screenGap(
  proposal: ScreenProposal,
  pairs: VisualCapturePair[],
  capture: ProofBriefAutoCapture,
  viewport: string | undefined,
): BriefScreenGap | undefined {
  const missed = capture.missedScreens?.find((screen) => sameState(screen, proposal));
  const { reason, viewports, previousOnly, reached } = missed ?? {};
  const why = {
    ...(reason ? { reason } : {}),
    ...(previousOnly ? { previousOnly } : {}),
  };
  if (pairs.length) {
    if (pairs.every(unchanged)) return { state: 'identical' };
    return viewports && !viewport ? { state: 'missed', viewports, ...why } : undefined;
  }
  if (capture.status === 'queued' || capture.status === 'capturing') return { state: 'pending' };
  if (capture.offer) return { state: 'approval' };
  if (!missed) return { state: 'not_captured' };
  if (reason === 'identical') return { state: 'identical' };
  const { lastScreen } = capture;
  return {
    state: 'missed',
    ...why,
    ...(reached && lastScreen
      ? {
          reached: {
            captureId: lastScreen.captureId,
            width: lastScreen.width,
            height: lastScreen.height,
          },
        }
      : {}),
  };
}

async function resolvePart(
  block: BriefPlanBlock,
  fallback: BriefPlanBlock | undefined,
  evidence: BriefEvidence,
): Promise<BriefPart | null> {
  const { id, caption, emphasis } = block;
  const base = { id, ...(caption ? { caption } : {}), ...(emphasis ? { emphasis } : {}) };
  switch (block.kind) {
    case 'text':
      return { ...base, kind: 'text', text: block.text };
    case 'values':
      return {
        ...base,
        kind: 'values',
        rows: await Promise.all(block.rows.map((row) => valueRow(row, evidence.diff))),
      };
    case 'code': {
      const { path, line, side = 'head' } = block;
      const diff = await evidence.diff(path);
      const at = line ? { line, side } : undefined;
      return { ...base, kind: 'code', path, excerpt: diff && excerpt(path, diff, at) };
    }
    case 'diagram': {
      const { nodes, edges, fileBindings = [], view = 'flow' } = block;
      return {
        ...base,
        kind: 'diagram',
        block: {
          kind: 'diagram_diff',
          title: caption ?? id,
          view,
          nodes,
          edges,
          fileBindings: await verifiedBindings({ nodes, fileBindings }, evidence.diff),
          provenance: { kind: 'agent_summary' },
        },
      };
    }
    case 'screen': {
      const proposal = evidence.screens[block.screen - 1];
      if (!proposal) return null;
      const viewport = block.viewport?.toLowerCase();
      const pairs = evidence.pairs.filter(
        ({ screen, viewport: size }) =>
          screen &&
          (!viewport || size.label.toLowerCase() === viewport) &&
          (sameState(screen, proposal) ||
            evidence.corrected.some(
              ({ from, to }) => sameState(from, proposal) && sameState(to, screen),
            )),
      );
      const gap = screenGap(proposal, pairs, evidence.capture, viewport);
      const other =
        fallback && gap && (!pairs.length || gap.state === 'identical')
          ? await resolvePart(fallback, undefined, evidence)
          : null;
      return {
        ...base,
        kind: 'screen',
        view: block.view ?? 'change',
        screen: screenState(proposal),
        pairs,
        ...(gap ? { gap } : {}),
        ...(other ? { fallback: other } : {}),
      };
    }
  }
}

async function resolveSection(section: BriefPlan['sections'][number], evidence: BriefEvidence) {
  const { columns, cells } = briefGrid(section);
  const blocks = new Map(section.blocks.map((block) => [block.id, block]));
  const spare = new Map(
    section.blocks.flatMap((block) =>
      cells.some((cell) => cell.id === block.id) ? [] : [[block.id, block] as const],
    ),
  );
  const parts: BriefComposition['sections'][number]['cells'] = [];
  for (const { id, column, row } of cells) {
    const block = blocks.get(id);
    if (!block) continue;
    const name = block.kind === 'screen' ? block.fallback : undefined;
    const part = await resolvePart(block, name ? spare.get(name) : undefined, evidence);
    if (!part) continue;
    if (name && part.kind === 'screen' && part.fallback) spare.delete(name);
    parts.push({ column, row, part });
  }
  return { columns, cells: parts };
}

export async function resolveBrief(
  { title, summary, sections }: BriefPlan,
  evidence: BriefEvidence,
): Promise<BriefComposition> {
  return {
    title,
    ...(summary ? { summary } : {}),
    sections: await Promise.all(
      sections.map(async (section) => ({
        ...(section.title ? { title: section.title } : {}),
        ...(section.text ? { text: section.text } : {}),
        ...(await resolveSection(section, evidence)),
      })),
    ),
  };
}

export async function leadPart({ sections: [first] }: BriefPlan, evidence: BriefEvidence) {
  if (!first) return;
  const { cells } = await resolveSection(first, evidence);
  return cells.find(({ part }) => part.kind !== 'text')?.part;
}

export function briefCoverage(
  plans: readonly { brief: BriefPlan; screens: ScreenProposal[] }[],
  files: readonly FileChangeView[],
) {
  const shown = new Set(
    plans.flatMap(({ brief, screens }) =>
      brief.sections.flatMap(({ blocks }) =>
        blocks.flatMap((block) => {
          if (block.kind === 'screen') return screens[block.screen - 1]?.files ?? [];
          if (block.kind === 'values') return block.rows.flatMap(({ path }) => path ?? []);
          if (block.kind === 'code') return block.path;
          return block.kind === 'diagram' ? (block.fileBindings ?? []).map(({ path }) => path) : [];
        }),
      ),
    ),
  );
  const missing = files
    .filter(({ path }) => !shown.has(path))
    .sort((a, b) => priority(a) - priority(b));
  return missing.length
    ? { paths: missing.slice(0, 12).map(({ path }) => path), count: missing.length }
    : undefined;
}

export function compositionDiagrams(composition: BriefComposition | undefined) {
  return (composition?.sections ?? []).flatMap(({ cells }) =>
    cells.flatMap(({ part }) => {
      const shown = part.kind === 'screen' ? part.fallback : part;
      return shown?.kind === 'diagram' ? [shown.block] : [];
    }),
  );
}

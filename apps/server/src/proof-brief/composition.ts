import type {
  BriefComposition,
  BriefPart,
  BriefPresentation,
  BriefScreenGap,
  BriefValueRow,
  FileChangeView,
} from '@corral/client';
import { hasBriefEvidence } from '@corral/client';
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
type LaterEdits = { files: ReadonlySet<string>; diff: ReadDiff };
type Diff = NonNullable<Awaited<ReturnType<ReadDiff>>>;
type Row = Extract<BriefPlanBlock, { kind: 'values' }>['rows'][number];
export type BriefEvidence = {
  screens: ScreenProposal[];
  corrected: NonNullable<Plan['correctedScreens']>;
  pairs: VisualCapturePair[];
  capture: ProofBriefAutoCapture;
  diff: ReadDiff;
};

const startsWord = /^[\p{L}\p{N}_]/u;
const endsWord = /(?:\p{L}|\p{N}|_)$/u;

function wholeValue(text: string, at: number, value: string) {
  const left = text.slice(Math.max(0, at - 2), at);
  const end = at + value.length;
  const right = text.slice(end, end + 2);
  if (startsWord.test(value) && endsWord.test(left)) return false;
  if (endsWord.test(value) && startsWord.test(right)) return false;
  if (/\d$/.test(value) && /^[.,]\d/.test(right)) return false;
  if (/^\d/.test(value)) {
    if (/\d[.,]$/.test(left)) return false;
    if (left.endsWith('-')) {
      let sign = at - 1;
      while (sign && /\s/.test(text[sign - 1] ?? '')) sign--;
      const operand = text.slice(Math.max(0, sign - 2), sign);
      if (!endsWord.test(operand) && !operand.endsWith(')') && !operand.endsWith(']')) return false;
    }
  }
  return true;
}

function valuePosition(text: string, value: string) {
  for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + 1)) {
    if (wholeValue(text, at, value)) return at;
  }
  return -1;
}

function replacement(old: string, next: string, before: string, after: string) {
  const rest = old.length - before.length;
  if (rest < 0 || rest !== next.length - after.length) return -1;
  let prefix = 0;
  while (prefix < rest && old[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (suffix < rest && old[old.length - 1 - suffix] === next[next.length - 1 - suffix]) suffix++;
  for (let at = rest - suffix; at <= prefix; at++) {
    if (
      old.startsWith(before, at) &&
      next.startsWith(after, at) &&
      wholeValue(old, at, before) &&
      wholeValue(next, at, after)
    )
      return at;
  }
  return -1;
}

function uniqueContext(lines: string[], prefix: string, suffix: string) {
  let found = false;
  for (const line of lines) {
    if (
      line.length < prefix.length + suffix.length ||
      !line.startsWith(prefix) ||
      !line.endsWith(suffix)
    )
      continue;
    if (found) return false;
    found = true;
  }
  return found;
}

function sourceLine(text: string, line: number, side: 'base' | 'head', at: number, size: number) {
  const budget = 240;
  if (text.length <= budget) return { text, line, side };
  const width = budget - 2;
  let start = Math.max(0, Math.min(text.length - width, at - Math.floor((width - size) / 2)));
  let end = start + width;
  if (/[\uDC00-\uDFFF]/.test(text[start] ?? '')) start++;
  if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? '')) end--;
  return {
    line,
    side,
    text: (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : ''),
  };
}

function changedLine(diff: Diff, { before, after }: Row) {
  if (!before || !after) {
    const value = after || before;
    if (!value) return;
    const side = after ? 'head' : 'base';
    for (const text of (after ? diff.base : diff.head).values()) {
      if (valuePosition(text, value) !== -1) return;
    }
    for (const [line, raw] of diff[side]) {
      const text = raw.trim();
      const at = valuePosition(text, value);
      if (at !== -1) return sourceLine(text, line, side, at, value.length);
    }
    return;
  }
  if (before === after) return;

  let shiftedPairsLeft = 256;
  for (const { base, head, removed, added } of diff.ranges) {
    if (!removed || !added) continue;
    const old = Array.from({ length: removed }, (_, i) => diff.base.get(base + i)?.trim() ?? '');
    const next = Array.from({ length: added }, (_, i) => diff.head.get(head + i)?.trim() ?? '');
    if (removed === added) {
      for (const [i, text] of next.entries()) {
        const at = replacement(old[i] ?? '', text, before, after);
        if (at !== -1) return sourceLine(text, head + i, 'head', at, after.length);
      }
      if (removed === 1) continue;
    }
    if (!shiftedPairsLeft) continue;
    const candidates = new Map<number, string[]>();
    for (const text of old) {
      if (!text.includes(before)) continue;
      const length = text.length - before.length;
      const group = candidates.get(length);
      if (group) group.push(text);
      else candidates.set(length, [text]);
    }
    for (const [i, text] of next.entries()) {
      if (!text.includes(after)) continue;
      for (const was of candidates.get(text.length - after.length) ?? []) {
        if (!shiftedPairsLeft) break;
        shiftedPairsLeft--;
        const at = replacement(was, text, before, after);
        if (at === -1) continue;
        const prefix = text.slice(0, at);
        const suffix = text.slice(at + after.length);
        if (uniqueContext(old, prefix, suffix) && uniqueContext(next, prefix, suffix))
          return sourceLine(text, head + i, 'head', at, after.length);
      }
      if (!shiftedPairsLeft) break;
    }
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
    ...(path && source ? { source: { ...source, path } } : {}),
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
  if (pairs.length && (!viewports || viewport)) {
    return pairs.every(unchanged) ? { state: 'identical' } : undefined;
  }
  if (capture.status === 'queued' || capture.status === 'capturing') return { state: 'pending' };
  if (capture.offer) return { state: 'approval' };
  if (!missed) return { state: 'not_captured' };
  if (reason === 'identical') return { state: 'identical' };
  const { lastScreen } = capture;
  return {
    state: 'missed',
    ...(viewports ? { viewports } : {}),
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

function codeExcerpt(path: string, diff: Diff, line: number | undefined, side: 'base' | 'head') {
  if (!line) return excerpt(path, diff);
  let nearest: number | undefined;
  for (const range of diff.ranges) {
    const count = side === 'base' ? range.removed : range.added;
    if (!count) continue;
    const start = range[side];
    const candidate = Math.min(Math.max(line, start), start + count - 1);
    if (nearest === undefined || Math.abs(candidate - line) < Math.abs(nearest - line))
      nearest = candidate;
    if (nearest === line) break;
  }
  return (nearest && excerpt(path, diff, { line: nearest, side })) || excerpt(path, diff);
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
      return { ...base, kind: 'code', path, excerpt: diff && codeExcerpt(path, diff, line, side) };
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

async function stillVerified(part: BriefPart, later: LaterEdits): Promise<BriefPart> {
  const shown = displayed(part);
  if (shown.kind !== 'values') return shown;
  const rows = await Promise.all(
    shown.rows.map(async (row) => {
      if (!row.source) return;
      if (!later.files.has(row.source.path)) return row;
      const current = await later.diff(row.source.path);
      if (current && changedLine(current, row)?.text === row.source.text) return row;
    }),
  );
  return { ...shown, rows: rows.filter((row) => row !== undefined) };
}

async function resolveSection(
  section: BriefPlan['sections'][number],
  evidence: BriefEvidence,
  mode: 'all' | 'lead',
  later?: LaterEdits,
) {
  const { columns, cells } = briefGrid(section);
  const blocks = new Map(section.blocks.map((block) => [block.id, block]));
  const spare = new Map(
    section.blocks.flatMap((block) =>
      cells.some((cell) => cell.id === block.id) ? [] : [[block.id, block] as const],
    ),
  );
  const code = new Map<string, BriefPart>();
  if (mode === 'all') {
    await Promise.all(
      cells.map(async ({ id }) => {
        const block = blocks.get(id);
        if (block?.kind !== 'code') return;
        const part = await resolvePart(block, undefined, evidence);
        if (part) code.set(id, part);
      }),
    );
  }
  const parts: BriefComposition['sections'][number]['cells'] = [];
  for (const { id, column, row } of cells) {
    const block = blocks.get(id);
    if (!block) continue;
    const name = block.kind === 'screen' ? block.fallback : undefined;
    const resolved =
      code.get(id) ?? (await resolvePart(block, name ? spare.get(name) : undefined, evidence));
    if (!resolved) continue;
    if (name && resolved.kind === 'screen' && resolved.fallback) spare.delete(name);
    const part = later ? await stillVerified(resolved, later) : resolved;
    if (mode === 'lead' && !hasBriefEvidence(part)) continue;
    parts.push({ column, row, part });
    if (mode === 'lead') break;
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
        ...(await resolveSection(section, evidence, 'all')),
      })),
    ),
  };
}

export async function leadPart(
  { sections }: BriefPlan,
  evidence: BriefEvidence,
  later?: LaterEdits,
) {
  const current = later
    ? {
        ...evidence,
        pairs: evidence.pairs.filter(
          ({ screen }) =>
            screen?.files.length && screen.files.every((path) => !later.files.has(path)),
        ),
      }
    : evidence;
  for (const section of sections) {
    const blocks = later
      ? section.blocks.filter(({ kind }) => kind !== 'code' && kind !== 'diagram')
      : section.blocks;
    const shown = blocks.length === section.blocks.length ? section : { blocks };
    const { cells } = await resolveSection(shown, current, 'lead', later);
    if (cells[0]) return cells[0].part;
  }
}

function displayed(part: BriefPart) {
  return part.kind === 'screen' && part.fallback ? part.fallback : part;
}

export function partDiagrams(part: BriefPart) {
  const shown = displayed(part);
  return shown.kind === 'diagram' ? [shown.block] : [];
}

function placedParts({
  composition,
  chapters,
}: Pick<BriefPresentation, 'composition' | 'chapters'>) {
  return composition
    ? composition.sections.flatMap(({ cells }) => cells.map(({ part }) => part))
    : (chapters ?? []).flatMap(({ part }) => part ?? []);
}

export function briefCoverage(
  presentation: Pick<BriefPresentation, 'composition' | 'chapters'>,
  files: readonly FileChangeView[],
) {
  const shown = new Set(
    placedParts(presentation)
      .map(displayed)
      .flatMap((part) => {
        switch (part.kind) {
          case 'screen':
            return part.pairs.flatMap((pair) =>
              unchanged(pair) ? [] : (pair.screen?.files ?? []),
            );
          case 'values':
            return part.rows.flatMap(({ source }) => source?.path ?? []);
          case 'code':
            return part.excerpt ? [part.path] : [];
          case 'diagram':
            return part.block.fileBindings.map(({ path }) => path);
          default:
            return [];
        }
      }),
  );
  const missing = files
    .filter(({ path }) => !shown.has(path))
    .sort((a, b) => priority(a) - priority(b));
  return missing.length
    ? { paths: missing.slice(0, 12).map(({ path }) => path), count: missing.length }
    : undefined;
}

export function compositionDiagrams(composition: BriefComposition | undefined) {
  if (!composition) return [];
  return placedParts({ composition }).flatMap(partDiagrams);
}

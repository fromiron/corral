import {
  OBSERVATION_KEYS,
  type ObservationKey,
  PR_BLOCK_END,
  PR_BLOCK_LABEL_MAX,
  PR_BLOCK_START,
  PR_BLOCK_VERSION,
  PR_BODY_LIMIT_BYTES,
  type PrAttempt,
  type PrAttemptRow,
  PrBlockFold,
  PrBlockInput,
  type PrBodySettings,
  type PrDriver,
  type PrFile,
  type PrFileOrigin,
  type PrHowItRan,
  type PrProofBrief,
  type PrTesting,
  ResourcePath,
  type VerificationReason,
} from '@corral/contracts';
import { sha256Hex } from './definition-hash.ts';
import { redactCredentialsAndPaths } from './redact.ts';

export interface PrBlockOptions {
  headSha: string;
  prPaths: readonly string[];
  fold?: PrBlockFold;
}

export type PrBlockLocation =
  | { kind: 'none' }
  | { kind: 'one'; start: number; end: number; block: string }
  | { kind: 'broken' };

export interface PrBodyPlanRequest {
  body: string;
  input: unknown;
  settings: PrBodySettings;
  headSha: string;
  prPaths: readonly string[];
  whenMissing?: 'skip' | 'insert';
}

export type PrBodyPlan =
  | { kind: 'write'; body: string; block: string; digest: string; fold: PrBlockFold }
  | { kind: 'same'; block: string; digest: string; fold: PrBlockFold }
  | { kind: 'skip'; reason: 'no_markers' | 'section_removed' | 'no_room' | 'sections_off' };

type Ready<T> = Extract<T, { state: 'ready' }>;
type Slot = PrBlockInput['testing' | 'proofBrief' | 'attempt' | 'files' | 'claims' | 'howItRan'];

const lf = (text: string) => text.replace(/\r\n/g, '\n');

export function utf8Bytes(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return bytes;
}

export function neutralizePrMarkers(text: string): string {
  return text.replace(/corral:evidence/gi, 'corral·evidence');
}

export function prBlockDigest(block: string): string {
  return sha256Hex(lf(block));
}

const inline = (text: string) =>
  neutralizePrMarkers(text.replace(/[\p{Cc}\u{2028}\u{2029}]+/gu, ' ')).replaceAll('\x60', "'");

function cut(text: string): string {
  const chars = [...text.trim()];
  return chars.length > PR_BLOCK_LABEL_MAX
    ? `${chars.slice(0, PR_BLOCK_LABEL_MAX).join('')}…`
    : chars.join('');
}

const code = (text: string) => `\x60${inline(text).trim() || '-'}\x60`;
const label = (raw: string) =>
  `\x60${cut(inline(redactCredentialsAndPaths(raw.replace(/\s+/g, ' '), []))) || '-'}\x60`;
const cell = (text: string) => text.replaceAll('|', '\\|');
const words = (value: string) => value.replaceAll('_', ' ');
const sha7 = (headSha: string) =>
  /^[0-9a-f]{7,64}$/.test(headSha) ? headSha.slice(0, 7) : 'unknown';
const wrap = (lines: readonly string[]) => [PR_BLOCK_START, ...lines, PR_BLOCK_END].join('\n');
const absent = (slot: Exclude<Slot, { state: 'ready' }>) =>
  slot.state === 'pending'
    ? 'pending'
    : slot.reason === 'not_reported'
      ? 'not reported'
      : slot.reason === 'unavailable'
        ? 'unavailable'
        : 'not recorded';
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const TESTING_WORDS: Record<PrTesting['checks'][number]['verdict'], string> = {
  passed: 'passed',
  failed: 'failed',
  inconclusive: 'inconclusive',
  running: 'running on this commit',
  queued: 'queued on this commit',
  skipped: 'skipped',
  not_run: 'not run',
};

type ComparisonReason = NonNullable<PrProofBrief['checks'][number]['comparisonReason']>;
const CHECK_REASONS: Record<VerificationReason | ComparisonReason, string> = {
  runtime_unavailable: 'the required runtime was unavailable',
  setup_failed: 'dependency installation failed',
  setup_changed_tree: 'dependency installation changed the temporary copy',
  start_failed: 'the check could not start',
  timed_out: 'the check timed out',
  signal: 'a signal stopped the check',
  target_changed: 'files changed during the check',
  target_unconfirmed: 'the temporary copy could not be verified',
  isolation_unconfirmed: 'process isolation could not be confirmed',
  cleanup_unconfirmed: 'cleanup could not be confirmed',
  configuration_changed: 'check conditions differ',
};

function checkText(verdict: string, reason?: VerificationReason, verificationId?: string) {
  if (verdict !== 'inconclusive') return verdict;
  const details = [reason && CHECK_REASONS[reason], verificationId && label(verificationId)].filter(
    Boolean,
  );
  return details.length ? `${verdict} (${details.join(', ')})` : verdict;
}

function testingSection(slot: PrBlockInput['testing'], head: string): string {
  if (slot.state !== 'ready') return `## Testing\n\n${capital(absent(slot))}`;
  const lines = slot.value.checks.map((check) =>
    check.verdict === 'not_run' && check.elsewhere
      ? '- ' +
        label(check.label) +
        ': not run on this commit (' +
        check.elsewhere +
        ' on different contents)'
      : `- ${label(check.label)}: ${checkText(TESTING_WORDS[check.verdict], check.reason, check.verificationId)}`,
  );
  return lines.length
    ? `## Testing\n\nRecorded by Corral for the contents of head ${head} (tree ${slot.value.tree.slice(0, 8)}):\n\n${lines.join('\n')}`
    : '## Testing\n\nNot run';
}

type ProofStatus = PrProofBrief['criteria']['status'];
const PROOF_CHANGE: Record<PrProofBrief['checks'][number]['change'], string> = {
  comparison_unavailable: 'Comparison unavailable',
  newly_failing: 'Newly failing',
  fixed: 'Fixed',
  unchanged: 'Unchanged',
  only_on_head: 'Only on head',
  not_run: 'Not run',
};
const PROOF_SIDE: Record<PrProofBrief['checks'][number]['head'], string> = {
  pass: 'pass',
  fail: 'fail',
  inconclusive: 'inconclusive',
  not_run: 'Not run',
  stale: 'Stale',
};

export function prProofCheckCells(row: PrProofBrief['checks'][number]) {
  const stale = row.base === 'stale' || row.head === 'stale';
  const unavailable =
    row.change === 'comparison_unavailable' ||
    row.head === 'inconclusive' ||
    (row.base === 'inconclusive' && row.head !== 'not_run');
  const reason = row.comparisonReason ? ` (${CHECK_REASONS[row.comparisonReason]})` : '';
  return {
    base: checkText(PROOF_SIDE[row.base], row.baseReason, row.baseVerificationId),
    head: checkText(PROOF_SIDE[row.head], row.headReason, row.headVerificationId),
    change: stale
      ? 'Stale'
      : unavailable
        ? PROOF_CHANGE.comparison_unavailable + reason
        : PROOF_CHANGE[row.change],
  };
}

function proofStatus(status: ProofStatus, headTree: string): string {
  switch (status.kind) {
    case 'observed':
      return `Observed · ${headTree.slice(0, 8)}`;
    case 'stale':
      return 'Stale';
    case 'agent_summary':
      return 'Agent summary';
    case 'unavailable':
      return `Comparison unavailable: ${status.reason}`;
  }
}

export function renderPrProofSection(slot: PrBlockInput['proofBrief']): string {
  if (slot.state !== 'ready') return `## Proof Brief\n\n${capital(absent(slot))}`;
  const { brief, comparison, criteria, checks, visual, captures } = slot.value;
  const lines = ['## Proof Brief', ''];
  const short = (tree: string | null) => tree?.slice(0, 8) || 'unverified';
  if (brief.baseTree !== comparison.baseTree || brief.headTree !== comparison.headTree)
    return [
      ...lines,
      'Stale — the Session Brief compares ' +
        short(brief.baseTree) +
        ' → ' +
        short(brief.headTree) +
        '; this PR compares ' +
        short(comparison.baseTree) +
        ' → ' +
        short(comparison.headTree) +
        '.',
    ].join('\n');
  const headTree = comparison.headTree;
  lines.push(`Base ${brief.baseTree} · Head ${headTree}`, '');
  lines.push(
    'Criteria: ' +
      criteria.count +
      ', review findings: ' +
      criteria.reviewFindings +
      ', counter-findings: ' +
      criteria.counterFindings +
      ' (' +
      proofStatus(criteria.status, headTree) +
      ')',
    '',
  );
  if (checks.length) lines.push('| Check | Base | Head | Change |', '| --- | --- | --- | --- |');
  for (const row of checks) {
    const { base, head, change } = prProofCheckCells(row);
    lines.push('| ' + cell(label(row.label)) + ' | ' + base + ' | ' + head + ' | ' + change + ' |');
  }
  if (!checks.length) lines.push('Checks: Not run');
  lines.push('');
  if (!visual.pairs.length) lines.push(proofStatus(visual.status, headTree));
  for (const scenario of visual.scenarios)
    if (scenario.status.kind === 'unavailable')
      lines.push(`${code(scenario.scenarioId)} — ${proofStatus(scenario.status, headTree)}`);
  for (const pair of visual.pairs)
    lines.push(
      pair.observed
        ? 'Visual comparison: ' +
            code(pair.scenarioId) +
            ' r' +
            pair.scenarioRevision +
            ' (' +
            pair.width +
            '×' +
            pair.height +
            ', ' +
            pair.theme +
            '), Observed · ' +
            brief.baseTree.slice(0, 8) +
            ' → ' +
            headTree.slice(0, 8)
        : 'Visual comparison: Stale',
    );
  if (captures?.pairs.length) {
    lines.push(
      '',
      `| Base | Head (captured at ${captures.headSha.slice(0, 8)}) |`,
      '| --- | --- |',
    );
    for (const pair of captures.pairs) {
      const image = (url: string) => `[![${inline(pair.scenarioId)}](${url}?raw=true)](${url})`;
      lines.push(`| ${image(pair.base)} | ${image(pair.head)} |`);
      if (pair.pixelDiffRatio !== null)
        lines.push(`| Pixel difference: ${Number((pair.pixelDiffRatio * 100).toFixed(3))}% | |`);
    }
  }
  return lines.join('\n');
}

const driverName = (driver: PrDriver) =>
  driver.kind === 'corral' ? 'Corral' : driver.preset ? `ACP (${driver.preset})` : 'ACP';

const ORIGIN_WORDS: Record<PrAttempt['group']['origin'], string> = {
  multi_model: 'multi-model',
  rerun: 'rerun',
  fork: 'fork',
  goal_round: 'goal round',
  request_round: 'revision',
  restart_continuation: 'restart continuation',
};
const HEAD_REASONS: Record<
  Extract<PrAttempt['headVsEnd'], { same: false }>['reasons'][number],
  string
> = {
  person: 'person',
  other_run: 'another run',
  outside_run: 'outside a run',
  unknown: 'unknown',
};

function headLine(input: PrBlockInput, shown: ReadonlySet<string>): string {
  const parts: string[] = [];
  if (input.attempt.state === 'ready') {
    const { this: own, group, headVsEnd } = input.attempt.value;
    parts.push(
      `Attempt ${own.label} of ${group.total} (${ORIGIN_WORDS[group.origin]})`,
      group.sameRequest ? 'same request' : 'different requests',
      group.sameStartTree ? 'same start snapshot' : 'different start snapshots',
    );
    if (!headVsEnd.same) {
      const paths = headVsEnd.paths.filter((path) => shown.has(path)).map(code);
      parts.push(
        "head differs from this attempt's end snapshot: " +
          headVsEnd.reasons.map((reason) => HEAD_REASONS[reason]).join(', ') +
          (paths.length ? ` (${paths.join(', ')})` : ''),
      );
    }
  } else if (input.attempt.state === 'pending') parts.push('Attempt pending');
  parts.push(`Updated ${input.asOf.slice(0, 10)} ${input.asOf.slice(11, 16)} UTC`);
  return parts.join(' · ');
}

function tally(entries: readonly (readonly [string, number])[]): string {
  const shown = entries.filter(([, count]) => count > 0);
  return shown.length ? shown.map(([name, count]) => `${count} ${name}`).join(', ') : 'none';
}

function attemptRow(row: PrAttemptRow, own: boolean): string {
  const checks = row.checks
    ? tally([
        ['passed', row.checks.passed],
        ['failed', row.checks.failed],
        ['inconclusive', row.checks.inconclusive],
        ['running', row.checks.running],
        ['not run', row.checks.notRun],
      ])
    : '-';
  const claims = row.claims
    ? `${row.claims.contradicted} contradicted, ${row.claims.unbacked} unbacked`
    : '-';
  return (
    '| ' +
    [
      own ? `**${row.label}**` : row.label,
      `${row.model ? cell(label(row.model)) : '-'} · ${driverName(row.driver)}`,
      row.runId ? cell(code(row.runId)) : '-',
      words(row.status),
      checks,
      row.files === null ? '-' : String(row.files),
      claims,
    ].join(' | ') +
    ' |'
  );
}

function attemptLines(slot: PrBlockInput['attempt'], folded: boolean): string[] {
  if (slot.state === 'pending') return ['Attempts: pending'];
  if (slot.state === 'missing')
    return slot.reason === 'no_group' ? [] : [`Attempts: ${absent(slot)}`];
  const { this: own, others } = slot.value;
  const head = [
    '| Attempt | Model · driver | Run | Status | Checks | Files | Unbacked claims |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  if (!folded) {
    const rows = [own, ...others].sort(
      (a, b) =>
        a.label.length - b.label.length || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
    );
    return [[...head, ...rows.map((row) => attemptRow(row, row === own))].join('\n')];
  }
  const statuses = new Map<string, number>();
  for (const row of others) statuses.set(row.status, (statuses.get(row.status) ?? 0) + 1);
  const table = [...head, attemptRow(own, true)].join('\n');
  return others.length
    ? [
        table,
        others.length +
          (others.length === 1 ? ' other attempt: ' : ' other attempts: ') +
          tally([...statuses].map(([status, count]) => [words(status), count] as const)),
      ]
    : [table];
}

const FILE_ORIGIN: Record<PrFileOrigin, string> = {
  write_tool: 'write tool',
  command: 'command',
  agent_reported: 'agent-reported',
  person: 'person',
  outside_run: 'outside a run',
  unknown: 'unknown',
};

function fileLines(
  slot: PrBlockInput['files'],
  prPaths: readonly string[],
  counted: boolean,
): string[] {
  const total = `Files in this PR: ${prPaths.length}`;
  if (slot.state !== 'ready')
    return [`${total}, origins ${slot.state === 'pending' ? 'pending' : absent(slot)}.`];
  const recorded = new Map<string, PrFile>();
  for (const file of slot.value) recorded.set(file.path, file);
  const rows = prPaths.map(
    (path): PrFile =>
      recorded.get(path) ?? {
        path,
        status: 'modified',
        origin: 'unknown',
        attempt: null,
        afterAttempt: false,
      },
  );
  const known = rows.filter((file) => file.origin !== 'unknown').length;
  const first = `${total}, origin recorded for ${known}.`;
  if (!rows.length) return [first];
  if (counted) {
    const counts = new Map<PrFileOrigin, number>();
    for (const file of rows) counts.set(file.origin, (counts.get(file.origin) ?? 0) + 1);
    return [
      first,
      [...counts].map(([origin, count]) => `${FILE_ORIGIN[origin]} ${count}`).join(' · '),
    ];
  }
  const table = ['| File | Change | Origin |', '| --- | --- | --- |'];
  for (const file of rows)
    table.push(
      '| ' +
        cell(code(file.path)) +
        ' | ' +
        (recorded.has(file.path) ? words(file.status) : '-') +
        ' | ' +
        FILE_ORIGIN[file.origin] +
        (file.attempt ? ` · ${file.attempt}` : '') +
        (file.afterAttempt ? ', after the attempt' : '') +
        ' |',
    );
  return [first, table.join('\n')];
}

function claimLine(slot: PrBlockInput['claims']): string {
  if (slot.state !== 'ready') return `Claims: ${absent(slot)}`;
  if (!slot.value.length) return 'Claims: none';
  return (
    'Claims: ' +
    slot.value
      .map(
        (claim) =>
          claim.kind +
          ' ' +
          words(claim.status) +
          (claim.backedBy.length ? ` by ${claim.backedBy.map(label).join(', ')}` : ''),
      )
      .join('; ')
  );
}

const LEVEL_KEYS: Record<ObservationKey, string> = {
  modelRequests: 'model requests',
  context: 'context',
  reasoning: 'reasoning',
  tools: 'tools',
  toolArgs: 'tool arguments',
  commands: 'commands',
  fileWrites: 'file writes',
  fileReads: 'file reads',
};

function howItRanLine(slot: PrBlockInput['howItRan']): string {
  if (slot.state !== 'ready') return `How it ran: ${absent(slot)}`;
  const run: PrHowItRan = slot.value;
  const levels = new Map<string, string[]>();
  for (const key of OBSERVATION_KEYS) {
    const { level, reason } = run.levels[key];
    const name = LEVEL_KEYS[key] + (reason ? ` (${words(reason)})` : '');
    levels.set(level, [...(levels.get(level) ?? []), name]);
  }
  const acp = run.driver.kind === 'acp';
  const basis = (acp ? run.permissionAnswers : run.toolCalls)
    .filter((entry) => entry.count > 0)
    .map(
      (entry) =>
        entry.count + ' by ' + words(entry.basis) + (entry.mode ? ` (${words(entry.mode)})` : ''),
    );
  return [
    `How it ran: ${driverName(run.driver)}`,
    ...[...levels].map(([level, keys]) => `${words(level)}: ${keys.join(', ')}`),
    (acp ? 'permission answers: ' : 'tool calls: ') + (basis.length ? basis.join(', ') : 'none'),
    `waited on the person: ${run.waitedOnPerson}`,
  ].join(' · ');
}

function summaryLine(origin: NonNullable<PrBlockInput['summaryOrigin']>): string {
  return (
    'Summary: ' +
    (origin.source === 'commits'
      ? 'commit list'
      : `written by ${origin.model ? label(origin.model) : 'a model'}`) +
    (origin.inputCut ? ', input cut' : '') +
    (origin.editedBeforeOpen === null
      ? ''
      : origin.editedBeforeOpen
        ? ', edited by a person before opening'
        : ', not edited before opening')
  );
}

function draw(
  input: PrBlockInput | null,
  settings: PrBodySettings,
  { headSha, prPaths, fold = 'full' }: PrBlockOptions,
): string | null {
  if (!settings.testing && !settings.proofBrief && !settings.evidence) return null;
  const head = sha7(headSha);
  if (!input) return wrap([`Corral evidence pending · head ${head}`]);
  if (fold === 'omitted')
    return wrap([`Corral evidence omitted, the body is too long · head ${head}`]);
  const paths = [...new Set(prPaths)].filter((path) => ResourcePath.safeParse(path).success);
  const sections: string[] = [];
  if (settings.testing) sections.push(testingSection(input.testing, head));
  if (settings.proofBrief) sections.push(renderPrProofSection(input.proofBrief));
  if (settings.evidence) {
    const parts = [`## Corral evidence · head ${head}`, headLine(input, new Set(paths))];
    if (settings.attempts) parts.push(...attemptLines(input.attempt, fold === 'attempts_folded'));
    if (settings.files) parts.push(...fileLines(input.files, paths, fold !== 'full'));
    if (settings.claims) parts.push(claimLine(input.claims));
    if (settings.howItRan) parts.push(howItRanLine(input.howItRan));
    if (settings.summaryOrigin && input.summaryOrigin) parts.push(summaryLine(input.summaryOrigin));
    sections.push(parts.join('\n\n'));
  }
  return wrap([sections.join('\n\n')]);
}

const checked = (input: unknown): PrBlockInput | null => {
  const parsed = PrBlockInput.safeParse(input);
  return parsed.success ? parsed.data : null;
};

export function renderPrBlock(
  input: unknown,
  settings: PrBodySettings,
  options: PrBlockOptions,
): string | null {
  return draw(checked(input), settings, options);
}

export function locatePrBlock(body: string): PrBlockLocation {
  const starts: { at: number; version: string | undefined }[] = [];
  const ends: number[] = [];
  let fence = '';
  let offset = 0;
  for (const raw of body.split('\n')) {
    const at = offset;
    offset += raw.length + 1;
    const line = raw.trimEnd();
    if (/[\r\u{2028}\u{2029}]/u.test(line)) continue;
    const mark = /^ {0,3}(\x60{3,}|~{3,})/.exec(line);
    if (fence) {
      if (mark?.[1]?.startsWith(fence) && line.length === mark[0].length) fence = '';
      continue;
    }
    if (mark?.[1] && !(mark[1][0] === '\x60' && line.includes('\x60', mark[0].length))) {
      fence = mark[1];
      continue;
    }
    const start = /^ {0,3}<!--\s*corral:evidence:start(?:\s+v(\d+)(?!\w))?(?:\s.*)?-->$/.exec(line);
    if (start) starts.push({ at, version: start[1] });
    else if (/^ {0,3}<!--\s*corral:evidence:end\s*-->$/.test(line)) ends.push(at + line.length);
  }
  if (!starts.length && !ends.length) return { kind: 'none' };
  const [start] = starts;
  const [end] = ends;
  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    !start ||
    end === undefined ||
    start.version !== String(PR_BLOCK_VERSION) ||
    end < start.at
  )
    return { kind: 'broken' };
  return { kind: 'one', start: start.at, end, block: lf(body.slice(start.at, end)) };
}

export function planPrBody({
  body,
  input,
  settings,
  headSha,
  prPaths,
  whenMissing = 'skip',
}: PrBodyPlanRequest): PrBodyPlan {
  const found = locatePrBlock(body);
  if (found.kind === 'broken') return { kind: 'skip', reason: 'section_removed' };
  if (found.kind === 'none' && whenMissing === 'skip')
    return { kind: 'skip', reason: 'no_markers' };
  const parsed = checked(input);
  const gap = !body || body.endsWith('\n\n') ? '' : body.endsWith('\n') ? '\n' : '\n\n';
  for (const fold of PrBlockFold.options) {
    const block = draw(parsed, settings, { headSha, prPaths, fold });
    if (block === null) return { kind: 'skip', reason: 'sections_off' };
    const next =
      found.kind === 'one'
        ? body.slice(0, found.start) + block + body.slice(found.end)
        : body + gap + block;
    if (utf8Bytes(next) > PR_BODY_LIMIT_BYTES) continue;
    const digest = prBlockDigest(block);
    return found.kind === 'one' && found.block === block
      ? { kind: 'same', block, digest, fold }
      : { kind: 'write', body: next, block, digest, fold };
  }
  return { kind: 'skip', reason: 'no_room' };
}

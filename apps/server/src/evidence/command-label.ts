import { basename } from 'node:path';

type Joint = ';' | '&&' | '||' | '|' | '&' | null;
interface Segment {
  words: string[];
  joint: Joint;
}

const SOURCE_LIMIT = 32_000;
const SETUP = new Set(
  'cd pushd popd export unset set source . true false : echo printf exit test [ [[ sleep wait trap mkdir which command if then else fi for do done while rm'.split(
    ' ',
  ),
);
const SEARCH = new Set(['rg', 'grep', 'egrep', 'fgrep', 'ag']);
const READ = new Set(
  'cat head tail sed awk ls find fd wc tree jq stat file diff pwd sort'.split(' '),
);
const PACKAGE = new Set(['pnpm', 'npm', 'yarn', 'bun']);
const RUN = new Set(
  'npx node python python3 deno cargo go make just docker vite vitest jest pytest tsc biome eslint playwright ruby java gradle mvn cmake uv pip pip3 curl wget gh'.split(
    ' ',
  ),
);

function segments(source: string): Segment[] {
  const out: Segment[] = [];
  let words: string[] = [];
  let word = '';
  let quote: string | null = null;
  let depth = 0;
  const heredocs: { end: string; tabs: boolean }[] = [];
  const endWord = () => {
    if (word) words.push(word);
    word = '';
  };
  const endSegment = (joint: Joint) => {
    endWord();
    if (words.length) out.push({ words, joint });
    words = [];
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i] as string;
    const next = source[i + 1];
    if (quote) {
      if (char === '\\' && quote === '"') i++;
      else if (char === quote) quote = null;
      word += char;
    } else if (char === '\\') {
      if (next !== '\n') word += char + (next ?? '');
      i++;
    } else if (char === "'" || char === '"' || char === '`') {
      quote = char;
      word += char;
    } else if (char === '(') {
      depth++;
      word += char;
    } else if (char === ')') {
      depth = Math.max(0, depth - 1);
      word += char;
    } else if (depth) word += char;
    else if (char === '#' && !word) {
      while (i + 1 < source.length && source[i + 1] !== '\n') i++;
    } else if (char === '<' && next === '<' && source[i + 2] !== '<') {
      const mark = /^<<(-?)\s*(['"]?)([A-Za-z_][\w-]*)\2/.exec(source.slice(i, i + 200));
      endWord();
      if (mark) {
        heredocs.push({ end: mark[3] as string, tabs: Boolean(mark[1]) });
        i += mark[0].length - 1;
      } else i++;
    } else if (char === '\n') {
      endSegment(';');
      for (const { end, tabs } of heredocs.splice(0)) {
        while (i < source.length) {
          const stop = source.indexOf('\n', i + 1);
          const line = source.slice(i + 1, stop < 0 ? undefined : stop);
          i = stop < 0 ? source.length : stop;
          if ((tabs ? line.replace(/^\t+/, '') : line) === end) break;
        }
      }
    } else if (char === ';') endSegment(';');
    else if (char === '|') {
      endSegment(next === '|' ? '||' : '|');
      if (next === '|' || next === '&') i++;
    } else if (char === '&' && next === '&') {
      endSegment('&&');
      i++;
    } else if (char === '&' && next !== '>' && source[i - 1] !== '>' && source[i - 1] !== '<')
      endSegment('&');
    else if (/\s/.test(char)) endWord();
    else word += char;
  }
  endSegment(null);
  return out;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
function invocation(segment: Segment) {
  const at = segment.words.findIndex((word) => !ASSIGNMENT.test(word));
  return at < 0
    ? null
    : { program: basename(segment.words[at] as string), words: segment.words.slice(at + 1) };
}

const WITH_VALUE = /^(?:--filter|-F|-C|--dir|--prefix|--cwd)$/;
function withoutOptions(words: string[]) {
  let at = 0;
  while (words[at]?.startsWith('-')) at += WITH_VALUE.test(words[at] as string) ? 2 : 1;
  return words.slice(at);
}

function commandAction(program: string, words: string[]) {
  const prefix = withoutOptions(words).slice(0, 3).join(' ');
  const verbs =
    program === 'git'
      ? /^(?:status|log|branch|diff|show|add|commit|push|pull|fetch|ls-remote|rev-parse|switch|worktree|remote|config)\b(?= |$)/
      : program === 'gh'
        ? /^(?:pr (?:list|view|create|checks|status)|repo view|auth status)\b(?= |$)/
        : PACKAGE.has(program)
          ? /^(?:(?:run |exec )?(?:(?:[a-z0-9]+:)?(?:test|build|lint|format|typecheck|check|e2e)(?::[a-z0-9]+){0,3}|vitest(?: run)?|biome(?: check| format)?|playwright(?: test)?|vite(?: build)?|tsc|install|dev))(?= |$)/
          : null;
  return verbs?.exec(prefix)?.[0];
}

const GIT_WRITES = /^(?:add|commit|push|pull|switch)/;
function rank(program: string, action: string | undefined, first: boolean) {
  if (SETUP.has(program)) return 9;
  if (PACKAGE.has(program) || RUN.has(program)) return action || !PACKAGE.has(program) ? 0 : 1;
  if (program === 'git') return action && GIT_WRITES.test(action) ? 0 : 4;
  if (SEARCH.has(program)) return 2;
  if (READ.has(program)) return 3;
  return first ? 1 : 10;
}

export function commandLabel(source: string | null, fallback: string, secret: boolean) {
  const calls = source
    ? segments(source.slice(0, SOURCE_LIMIT)).flatMap((segment, index, all) => {
        const call = all[index - 1]?.joint === '|' ? null : invocation(segment);
        return call ? [{ ...call, action: commandAction(call.program, call.words) }] : [];
      })
    : [];
  const meant = calls.findIndex((call) => !SETUP.has(call.program));
  const best = calls
    .map((call, index) => ({ call, rank: rank(call.program, call.action, index === meant) }))
    .reduce<{ call: (typeof calls)[number]; rank: number } | null>(
      (held, entry) => (entry.rank < 10 && (!held || entry.rank < held.rank) ? entry : held),
      null,
    )?.call;
  const program = best?.program || calls[0]?.program || basename(fallback);
  return { program, ...(best?.action && !secret ? { action: best.action } : {}) };
}

export function foundNothing(source: string | null, exitCode: number | null) {
  if (exitCode !== 1 || !source || source.length > SOURCE_LIMIT) return false;
  const all = segments(source);
  if (
    all.some(({ words }) => words[0] === 'set' && /^-\w*e|pipefail/.test(words.slice(1).join(' ')))
  )
    return false;
  const searches = (segment: Segment | undefined) =>
    segment ? SEARCH.has(invocation(segment)?.program ?? '') : false;
  let at = all.length - 1;
  if (!searches(all[at])) return false;
  while (at > 0 && ['&&', '|'].includes(all[at - 1]?.joint ?? '')) {
    if (all[at - 1]?.joint === '&&' && !searches(all[at - 1])) return false;
    at--;
  }
  return true;
}

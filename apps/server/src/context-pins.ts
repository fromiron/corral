import {
  CONTEXT_PIN_MAX_BYTES,
  type ContextPinRequest,
  type ErrorCode,
  TERMINAL_RUN_STATUSES,
  type TextAttachment,
} from '@corral/contracts';
import {
  createTextAttachment,
  type RunSummary,
  redactCredentialsAndPaths,
  type WorkSession,
} from '@corral/core';
import { gitText } from './files/git.ts';
import { type GhRunner, isGhSignedOut, parseGitHubRemote } from './pull-requests/gh.ts';

export const CONTEXT_PIN_LIMITS = {
  turns: 8,
  request: 2_000,
  answer: 4_000,
  objective: 2_000,
  body: 12_000,
  files: 100,
  bytes: CONTEXT_PIN_MAX_BYTES,
};

export interface ContextPinDeps {
  session(sessionId: string): Promise<WorkSession | null>;
  runs(): readonly RunSummary[];
  turn(runId: string): { request: string; answer: string | null } | null;
  folders(
    sessionId: string,
    projectId: string,
  ): Promise<{ repository: string | null; roots: string[] }>;
  gh: GhRunner;
  now(): string;
}

export type ContextPinResult =
  | { ok: true; attachment: TextAttachment }
  | { ok: false; code: ErrorCode; message: string };

const refuse = (code: ErrorCode, message: string): ContextPinResult => ({
  ok: false,
  code,
  message,
});

const bytesOf = (text: string) => Buffer.byteLength(text, 'utf8');

function sliceChars(text: string, max: number) {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text.charAt(max - 1)) ? max - 1 : max;
  return text.slice(0, end);
}

function cut(text: string, max: number) {
  return text.length > max
    ? { text: `${sliceChars(text, max)}…`, cut: true }
    : { text, cut: false };
}

function fitBytes(text: string, max: number) {
  if (bytesOf(text) <= max) return text;
  const bytes = Buffer.from(text, 'utf8').subarray(0, Math.max(0, max - 3));
  return `${new TextDecoder('utf-8').decode(bytes).replace(/�$/u, '')}…`;
}

function attachmentName(base: string) {
  const name = sliceChars(
    base
      .replace(/[/\\\p{Cc}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    100,
  ).trim();
  return `${name || 'conversation'}.md`;
}

export async function pinContext(
  deps: ContextPinDeps,
  sessionId: string,
  request: ContextPinRequest,
): Promise<ContextPinResult> {
  const requester = await deps.session(sessionId);
  if (!requester) return refuse('TARGET_NOT_FOUND', 'no such session');
  return request.kind === 'thread'
    ? pinThread(deps, requester, request.sessionId)
    : pinPullRequest(deps, requester, request.number);
}

async function pinThread(
  deps: ContextPinDeps,
  requester: WorkSession,
  targetId: string,
): Promise<ContextPinResult> {
  if (targetId === requester.sessionId)
    return refuse('CAPABILITY_DENIED', 'a conversation cannot pin itself');
  const target = await deps.session(targetId);
  if (!target) return refuse('TARGET_NOT_FOUND', 'no such conversation');
  if (target.projectId !== requester.projectId)
    return refuse('CAPABILITY_DENIED', 'the conversation belongs to another project');
  const { roots } = await deps.folders(target.sessionId, target.projectId);
  const clean = (text: string) => redactCredentialsAndPaths(text, roots);
  const ended = deps
    .runs()
    .filter((run) => run.sessionId === target.sessionId && TERMINAL_RUN_STATUSES.has(run.status))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const kept = ended.slice(-CONTEXT_PIN_LIMITS.turns).flatMap((run) => {
    const turn = deps.turn(run.runId);
    return turn ? [{ runId: run.runId, ...turn }] : [];
  });
  const snapshotAt = deps.now();
  const objective = cut(clean(target.objective), CONTEXT_PIN_LIMITS.objective);
  let truncated = objective.cut || ended.length > CONTEXT_PIN_LIMITS.turns;
  const head = (count: number) =>
    [
      `# Conversation: ${clean(target.title)}`,
      ...(objective.text ? [`Objective: ${objective.text}`] : []),
      `Revision ${target.revision}; ${count} of ${ended.length} ended turns; pinned ${snapshotAt}`,
    ].join('\n');
  const blocks: { runId: string; text: string }[] = [];
  let used = bytesOf(head(CONTEXT_PIN_LIMITS.turns)) + 64;
  for (const turn of kept.reverse()) {
    const asked = cut(clean(turn.request), CONTEXT_PIN_LIMITS.request);
    const answered =
      turn.answer === null ? null : cut(clean(turn.answer), CONTEXT_PIN_LIMITS.answer);
    const text = [
      '### Request',
      asked.text,
      '### Answer',
      answered ? answered.text : '(no answer)',
    ].join('\n');
    if (used + bytesOf(text) + 16 > CONTEXT_PIN_LIMITS.bytes) {
      truncated = true;
      break;
    }
    truncated ||= asked.cut || Boolean(answered?.cut);
    used += bytesOf(text) + 16;
    blocks.unshift({ runId: turn.runId, text });
  }
  const text = [
    head(blocks.length),
    ...blocks.map((block, index) => `\n## Turn ${index + 1}\n${block.text}`),
  ].join('\n');
  const last = blocks.at(-1)?.runId;
  const throughEntryId = last
    ? (target.entries.find((entry) => entry.runId === last && entry.intent !== 'steer')?.entryId ??
      null)
    : null;
  return {
    ok: true,
    attachment: createTextAttachment(attachmentName(clean(target.title)), 'text/markdown', text, {
      kind: 'thread',
      projectId: target.projectId,
      sessionId: target.sessionId,
      revision: target.revision,
      throughEntryId,
      throughRunId: ended.at(-1)?.runId ?? null,
      turns: blocks.length,
      snapshotAt,
      truncated,
    }),
  };
}

interface GhPullRequest {
  number?: unknown;
  title?: unknown;
  state?: unknown;
  isDraft?: unknown;
  body?: unknown;
  url?: unknown;
  baseRefName?: unknown;
  headRefName?: unknown;
  headRefOid?: unknown;
  files?: unknown;
}

const PR_FIELDS = 'number,title,state,isDraft,body,url,baseRefName,headRefName,headRefOid,files';
const text = (value: unknown) => (typeof value === 'string' ? value : '');

async function pinPullRequest(
  deps: ContextPinDeps,
  requester: WorkSession,
  number: number,
): Promise<ContextPinResult> {
  const { repository: folder, roots } = await deps.folders(
    requester.sessionId,
    requester.projectId,
  );
  const clean = (value: unknown, max: number) =>
    cut(redactCredentialsAndPaths(text(value), roots), max);
  const origin = folder
    ? parseGitHubRemote(
        await gitText(folder, ['config', '--get', 'remote.origin.url']).catch(() => ''),
      )
    : null;
  if (!origin) return refuse('CAPABILITY_DENIED', 'the work folder is not a GitHub repository');
  const repository = `${origin.owner}/${origin.name}`;
  const viewed = await deps.gh([
    'pr',
    'view',
    String(number),
    '--repo',
    repository,
    '--json',
    PR_FIELDS,
  ]);
  if (viewed.code === 'missing') return refuse('CAPABILITY_DENIED', 'gh is not installed');
  if (isGhSignedOut(viewed)) return refuse('CAPABILITY_DENIED', 'gh is not signed in');
  if (viewed.code !== 0)
    return /\b(HTTP\s+404|no pull requests found|Could not resolve to a PullRequest)\b/i.test(
      viewed.stderr ?? '',
    )
      ? refuse('TARGET_NOT_FOUND', 'no such pull request')
      : refuse('CAPABILITY_DENIED', 'GitHub could not be read');
  let pr: GhPullRequest;
  try {
    pr = JSON.parse(viewed.stdout) as GhPullRequest;
  } catch {
    return refuse('CAPABILITY_DENIED', 'GitHub could not be read');
  }
  const headSha = text(pr.headRefOid);
  const baseRef = redactCredentialsAndPaths(text(pr.baseRefName), roots);
  const baseRefName = sliceChars(baseRef, 255);
  if (pr.number !== number || !/^[a-f0-9]{40}$/.test(headSha) || !baseRefName)
    return refuse('CAPABILITY_DENIED', 'GitHub could not be read');
  const observedAt = deps.now();
  const listed = Array.isArray(pr.files) ? pr.files : [];
  const paths = listed.slice(0, CONTEXT_PIN_LIMITS.files).map((file) => {
    const entry = (file ?? {}) as { path?: unknown; additions?: unknown; deletions?: unknown };
    const path = clean(entry.path, 300);
    return {
      cut: path.cut,
      line: `- ${path.text} (+${Number(entry.additions) || 0} −${Number(entry.deletions) || 0})`,
    };
  });
  const files = paths.map((path) => path.line);
  const title = clean(pr.title, 300);
  const headRef = clean(pr.headRefName, 255);
  const body = clean(pr.body, CONTEXT_PIN_LIMITS.body);
  let truncated =
    baseRefName !== baseRef ||
    body.cut ||
    title.cut ||
    headRef.cut ||
    paths.some((path) => path.cut) ||
    listed.length > files.length;
  const render = (description: string) =>
    [
      `# Pull request #${number}: ${title.text}`,
      `Repository: ${repository}`,
      `State: ${text(pr.state)}${pr.isDraft === true ? ' (draft)' : ''}`,
      `Base: ${baseRefName}; head: ${headRef.text} at ${headSha}`,
      `Observed: ${observedAt}`,
      ...(typeof pr.url === 'string' ? [`URL: ${pr.url}`] : []),
      '',
      '## Description',
      description || '(empty)',
      '',
      `## Changed files (${files.length} of ${listed.length})`,
      ...files,
    ].join('\n');
  let rendered = render(body.text);
  if (bytesOf(rendered) > CONTEXT_PIN_LIMITS.bytes) {
    truncated = true;
    const room = CONTEXT_PIN_LIMITS.bytes - bytesOf(render(''));
    rendered = fitBytes(
      render(fitBytes(body.text, Math.max(0, room - 16))),
      CONTEXT_PIN_LIMITS.bytes,
    );
  }
  return {
    ok: true,
    attachment: createTextAttachment(`PR-${number}.md`, 'text/markdown', rendered, {
      kind: 'pull_request',
      repository,
      number,
      headSha,
      baseRefName,
      observedAt,
      truncated,
    }),
  };
}

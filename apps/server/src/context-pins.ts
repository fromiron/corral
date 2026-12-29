import {
  CONTEXT_PIN_MAX_BYTES,
  type ContextPinRequest,
  type ErrorCode,
  type GitHubPinDeniedReason,
  type GitHubWorkDetail,
  TERMINAL_RUN_STATUSES,
  type TextAttachment,
  type TextAttachmentProvenance,
} from '@corral/contracts';
import {
  createTextAttachment,
  type RunSummary,
  redactCredentialsAndPaths,
  type WorkSession,
} from '@corral/core';
import { gitText } from './files/git.ts';
import { denyGitHubPin, readGitHubPin, recentGitHubItems } from './github-pin-read.ts';
import { type GhRunner, parseGitHubRemote } from './pull-requests/gh.ts';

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
  runs(sessionId: string): readonly RunSummary[];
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
  | { ok: false; code: ErrorCode; message: string; reason?: GitHubPinDeniedReason };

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
  const bytes = Buffer.from(text);
  let end = max - Buffer.byteLength('…');
  while ((bytes.readUInt8(end) & 0xc0) === 0x80) end--;
  return `${bytes.toString('utf8', 0, end)}…`;
}

function attachmentName(base: string) {
  const name = base
    .replace(/[/\\\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    value: `${sliceChars(name, 100).trim() || 'conversation'}.md`,
    cut: name.length > 100,
  };
}

export async function pinContext(
  deps: ContextPinDeps,
  sessionId: string,
  request: ContextPinRequest,
): Promise<ContextPinResult> {
  const requester = await deps.session(sessionId);
  if (!requester) return refuse('TARGET_NOT_FOUND', 'no such session');
  switch (request.kind) {
    case 'thread':
      return pinThread(deps, requester, request.sessionId);
    case 'issue':
    case 'pull_request':
    case 'github_number':
      return pinGitHubNumber(deps, requester, request);
  }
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
  const clean = (text: string) =>
    redactCredentialsAndPaths(text, roots).replace(/[\p{Cs}\0]/gu, '�');
  const ended = deps
    .runs(target.sessionId)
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
    attachment: createTextAttachment(
      attachmentName(clean(target.title)).value,
      'text/markdown',
      text,
      {
        kind: 'thread',
        projectId: target.projectId,
        sessionId: target.sessionId,
        revision: target.revision,
        throughEntryId,
        throughRunId: ended.at(-1)?.runId ?? null,
        turns: blocks.length,
        snapshotAt,
        truncated,
      },
    ),
  };
}

async function gitHubPinRepository(deps: ContextPinDeps, requester: WorkSession) {
  const { repository: folder, roots } = await deps.folders(
    requester.sessionId,
    requester.projectId,
  );
  const origin = folder
    ? parseGitHubRemote(
        await gitText(folder, ['config', '--get', 'remote.origin.url']).catch(() => ''),
      )
    : null;
  if (!origin) return denyGitHubPin('not_github');
  const clean = (value: string) =>
    redactCredentialsAndPaths(value, roots).replace(/[\p{Cs}\0]/gu, '�');
  const repository = `${origin.owner}/${origin.name}`;
  if (clean(repository) !== repository || origin.owner.length > 100 || origin.name.length > 100)
    return denyGitHubPin('read_failed');
  return { ok: true as const, origin, clean, repository };
}
export async function listGitHubCandidates(deps: ContextPinDeps, sessionId: string, query: string) {
  const session = await deps.session(sessionId);
  if (!session)
    return { ok: false as const, code: 'TARGET_NOT_FOUND' as const, message: 'TARGET_NOT_FOUND' };
  const target = await gitHubPinRepository(deps, session);
  if (!target.ok) return target;
  const recent = await recentGitHubItems(deps.gh, target.repository);
  if (!recent.ok) return recent;
  const q = query.trim().toLowerCase().replace(/^#/, '');
  const items = recent.items
    .map((v) => ({ ...v, title: sliceChars(target.clean(v.title), 200) }))
    .filter((v) => String(v.number).includes(q) || v.title.toLowerCase().includes(q));
  return { ok: true as const, items };
}

async function pinGitHubNumber(
  deps: ContextPinDeps,
  requester: WorkSession,
  request: Exclude<ContextPinRequest, { kind: 'thread' }>,
): Promise<ContextPinResult> {
  const targetRepo = await gitHubPinRepository(deps, requester);
  if (!targetRepo.ok) return targetRepo;
  const result = await readGitHubAttachment(deps, targetRepo, request);
  return result.ok ? { ok: true, attachment: result.attachment } : result;
}

export async function readGitHubAttachment(
  deps: Pick<ContextPinDeps, 'gh' | 'now'>,
  {
    origin,
    clean,
    repository,
  }: {
    origin: { owner: string; name: string };
    clean: (text: string) => string;
    repository: string;
  },
  { number, kind }: Exclude<ContextPinRequest, { kind: 'thread' }>,
  work = false,
) {
  const read = await readGitHubPin(deps.gh, origin.owner, origin.name, number, work);
  if (!read.ok) return read;
  const { target } = read;
  if (kind === 'issue' && target.__typename === 'PullRequest')
    return denyGitHubPin('is_pull_request');
  if (kind === 'pull_request' && target.__typename === 'Issue') return denyGitHubPin('is_issue');

  const title = cut(clean(target.title), 300);
  const isPR = target.__typename === 'PullRequest';
  const name = attachmentName(`${isPR ? 'PR' : 'Issue'}-${number} ${title.text}`);
  const observedAt = deps.now();
  const labels = (target.labels?.nodes ?? [])
    .filter((node) => node !== null)
    .slice(0, 100)
    .map((label) => clean(label.name));
  const comments = (target.comments.nodes ?? [])
    .filter((node) => node !== null)
    .slice(-10)
    .map((comment) => clean(comment.body));
  let truncated =
    name.cut ||
    title.cut ||
    !target.labels?.nodes ||
    !target.comments.nodes ||
    target.labels.totalCount > labels.length ||
    target.comments.totalCount > comments.length;
  const state = isPR ? target.prState : target.state;
  const lines = [
    `# ${isPR ? 'Pull request' : 'Issue'} #${number}: ${title.text}`,
    `Repository: ${repository}`,
    `State: ${state}${isPR && target.isDraft ? ' (draft)' : ''}`,
    `Observed: ${observedAt}`,
    `URL: https://github.com/${repository}/${isPR ? 'pull' : 'issues'}/${number}`,
  ];
  if (labels.length) lines.push(`Labels: ${labels.join(', ')}`);
  const source = { repository, number, observedAt };
  let provenance: Extract<TextAttachmentProvenance, { kind: 'issue' | 'pull_request' }>;
  let body = clean(target.body);
  const sections: GitHubWorkDetail['sections'] = [];
  const appendSection = (kind: GitHubWorkDetail['sections'][number]['kind'], contents: string) => {
    const start = lines.join('\n').length + 1;
    lines.push(contents);
    if (contents) sections.push({ kind, start, end: start + contents.length });
  };
  if (target.__typename === 'Issue') {
    lines.push(`Updated: ${target.updatedAt}`);
    provenance = {
      ...source,
      kind: 'issue',
      truncated,
      state: target.state,
      updatedAt: target.updatedAt,
    };
  } else {
    const base = clean(target.baseRefName);
    const baseRefName = sliceChars(base, 255);
    const head = cut(clean(target.headRefName), 255);
    const description = cut(body, CONTEXT_PIN_LIMITS.body);
    body = description.text;
    const files = (target.files?.nodes ?? [])
      .filter((node) => node !== null)
      .slice(0, CONTEXT_PIN_LIMITS.files);
    truncated ||=
      baseRefName !== base ||
      head.cut ||
      description.cut ||
      !target.files?.nodes ||
      files.length < target.files.totalCount;
    lines.push(
      `Base: ${baseRefName}; head: ${head.text} at ${target.headRefOid}`,
      '',
      `## Changed files (${files.length} of ${target.files?.totalCount ?? 'unknown'})`,
    );
    const changeLines = files.map((file) => {
      const path = cut(clean(file.path), 300);
      truncated ||= path.cut;
      return `- ${path.text} (+${file.additions} −${file.deletions})`;
    });
    if (changeLines.length) appendSection('files', changeLines.join('\n'));
    provenance = {
      ...source,
      kind: 'pull_request',
      truncated,
      headSha: target.headRefOid,
      baseRefName,
    };
  }
  lines.push('', '## Description');
  if (body) appendSection('body', body);
  else lines.push('(empty)');
  if (comments.length) {
    lines.push('', '## Comments');
    appendSection('comments', comments.join('\n\n'));
  }
  const rendered = lines.join('\n');
  const snapshot = fitBytes(rendered, CONTEXT_PIN_LIMITS.bytes);
  provenance.truncated ||= snapshot !== rendered;
  return {
    ok: true as const,
    read,
    sections: sections
      .filter((s) => s.start < snapshot.length)
      .map((s) => ({ ...s, end: Math.min(s.end, snapshot.length) })),
    attachment: createTextAttachment(name.value, 'text/markdown', snapshot, provenance),
  };
}

import type {
  PullRequestRemarkSource,
  PullRequestTimeline,
  PullRequestTimelineQuery,
} from '@corral/contracts';
import { z } from 'zod';
import { WorkspaceError } from '../files/service.ts';
import type { GhRunner } from './gh.ts';

const fields = 'id body url isMinimized lastEditedAt author { login }';
const pageInfo = 'pageInfo { hasNextPage endCursor }';
const comments = `nodes { ${fields} createdAt } ${pageInfo}`;
const activityQuery = `query($owner:String!,$name:String!,$number:Int!,
  $commentsAfter:String,$reviewsAfter:String,$threadsAfter:String,
  $withComments:Boolean!,$withReviews:Boolean!,$withThreads:Boolean!) {
  viewer { login } repository(owner:$owner,name:$name) { pullRequest(number:$number) {
    headRefOid author { login }
    comments(first:100,after:$commentsAfter) @include(if:$withComments) { ${comments} }
    reviews(first:100,after:$reviewsAfter) @include(if:$withReviews) {
      nodes { ${fields} submittedAt state } ${pageInfo}
    }
    reviewThreads(first:100,after:$threadsAfter) @include(if:$withThreads) {
      nodes { id comments(first:100) { ${comments} } } ${pageInfo}
    }
  } }
}`;
const threadQuery = `query($id:ID!,$after:String!) { node(id:$id) {
  ... on PullRequestReviewThread { comments(first:100,after:$after) { ${comments} } }
} }`;
const actor = z.object({ login: z.string().min(1) }).nullable();
const note = z.object({
  id: z.string().min(1),
  url: z.url(),
  author: actor,
  body: z.string(),
  isMinimized: z.boolean(),
  lastEditedAt: z.iso.datetime().nullable(),
});
const comment = note.extend({ createdAt: z.iso.datetime() });
const review = note.extend({ state: z.string(), submittedAt: z.iso.datetime().nullable() });
const connection = <T extends z.ZodType>(node: T) =>
  z.object({
    nodes: z.array(node.nullable()),
    pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }),
  });
const commentPage = connection(comment);
const activity = z.object({
  viewer: actor,
  repository: z.object({
    pullRequest: z.object({
      headRefOid: z.string(),
      author: actor,
      comments: commentPage.optional(),
      reviews: connection(review).optional(),
      reviewThreads: connection(z.object({ id: z.string(), comments: commentPage })).optional(),
    }),
  }),
});
const threadPage = z.object({ node: z.object({ comments: commentPage }) });
const invalid = () => new Error('PR activity unavailable');

function next(page: { pageInfo: { hasNextPage: boolean; endCursor: string | null } }) {
  if (!page.pageInfo.hasNextPage) return null;
  if (!page.pageInfo.endCursor) throw invalid();
  return page.pageInfo.endCursor;
}

export type Remark = Omit<PullRequestRemarkSource, 'included'> & {
  body: string;
  createdAt: string;
};
async function graph<T extends z.ZodType>(
  gh: GhRunner,
  query: string,
  args: string[],
  schema: T,
): Promise<z.output<T>> {
  const result = await gh(['api', 'graphql', '-f', 'query=' + query, ...args]);
  if (result.code !== 0) throw invalid();
  const { data, errors } = JSON.parse(result.stdout);
  if (errors?.length) throw invalid();
  return schema.parse(data);
}

export async function readPullRequestRemarks(gh: GhRunner, repo: string, number: number) {
  const [owner, name] = repo.split('/');
  const base = ['-f', 'owner=' + owner, '-f', 'name=' + name, '-F', 'number=' + number];
  const remarks: Remark[] = [];
  let own: string | undefined;
  let head = '';
  function add(kind: Remark['kind'], item: z.infer<typeof note>, createdAt: string, fallback = '') {
    if (item.isMinimized) return;
    remarks.push({
      kind,
      createdAt,
      id: item.id,
      author: item.author?.login ?? null,
      url: item.url,
      change: item.lastEditedAt ? 'edited' : 'new',
      revisionAt: item.lastEditedAt ?? createdAt,
      body: item.body.trim() || fallback,
    });
  }
  let commentsAfter: string | null = null;
  let reviewsAfter: string | null = null;
  let threadsAfter: string | null = null;
  let pageNumber = 0;
  do {
    if (pageNumber >= 10) throw invalid();
    const first = pageNumber++ === 0;
    const cursors = { commentsAfter, reviewsAfter, threadsAfter } as Record<string, string | null>;
    const args = Object.entries(cursors).flatMap(([key, value]) =>
      value ? ['-f', key + '=' + value] : [],
    );
    const withComments = first || !!commentsAfter;
    const withReviews = first || !!reviewsAfter;
    const withThreads = first || !!threadsAfter;
    const result = await graph(
      gh,
      activityQuery,
      [
        ...base,
        ...args,
        '-F',
        'withComments=' + withComments,
        '-F',
        'withReviews=' + withReviews,
        '-F',
        'withThreads=' + withThreads,
      ],
      activity,
    );
    const pr = result.repository.pullRequest;
    if (first) {
      head = pr.headRefOid;
      own = (result.viewer ?? pr.author)?.login.toLowerCase();
    }
    if (withComments) {
      if (!pr.comments) throw invalid();
      for (const item of pr.comments.nodes) if (item) add('comment', item, item.createdAt);
      commentsAfter = next(pr.comments);
    }
    if (withReviews) {
      if (!pr.reviews) throw invalid();
      for (const item of pr.reviews.nodes)
        if (
          item?.submittedAt &&
          (item.body.trim() || ['APPROVED', 'CHANGES_REQUESTED'].includes(item.state))
        )
          add('review', item, item.submittedAt, item.state);
      reviewsAfter = next(pr.reviews);
    }
    if (withThreads) {
      if (!pr.reviewThreads) throw invalid();
      for (const thread of pr.reviewThreads.nodes) {
        if (!thread) continue;
        let page = thread.comments;
        const visited = new Set<string>();
        for (;;) {
          for (const item of page.nodes) if (item) add('review_comment', item, item.createdAt);
          const cursor = next(page);
          if (!cursor) break;
          if (visited.has(cursor)) throw invalid();
          visited.add(cursor);
          page = (
            await graph(
              gh,
              threadQuery,
              ['-f', 'id=' + thread.id, '-f', 'after=' + cursor],
              threadPage,
            )
          ).node.comments;
        }
      }
      threadsAfter = next(pr.reviewThreads);
    }
  } while (commentsAfter || reviewsAfter || threadsAfter);
  return { head, own, remarks: remarks.sort((a, b) => a.createdAt.localeCompare(b.createdAt)) };
}

export interface CommentRead {
  startedAt: string;
  result: Awaited<ReturnType<typeof readPullRequestRemarks>> | null;
}

export function isReviewAcknowledgement(remark: Remark) {
  return (
    remark.author?.toLowerCase().replace(/\[bot\]$/, '') === 'coderabbitai' &&
    /<!-- This is an auto-generated reply by CodeRabbit -->[\s\S]*?<summary>[^\p{L}<]*Actions? performed<\/summary>\s*(?:<dl>\s*<dd>\s*<br>\s*)?(?:Full review|Review) triggered\./u.test(
      remark.body.slice(0, 1000),
    )
  );
}

const timelineQuery = `query($owner:String!,$name:String!,$number:Int!,
 $commentsAfter:String,$reviewsAfter:String,$threadsAfter:String,$repliesAfter:String,
 $withComments:Boolean!,$withReviews:Boolean!,$withThreads:Boolean!) {
 viewer { id } repository(owner:$owner,name:$name) { nameWithOwner pullRequest(number:$number) {
 number headRefOid baseRefOid
 comments(first:40,after:$commentsAfter) @include(if:$withComments) { ${comments} }
 reviews(first:40,after:$reviewsAfter) @include(if:$withReviews) {
 nodes { ${fields} submittedAt state } ${pageInfo} }
 reviewThreads(first:1,after:$threadsAfter) @include(if:$withThreads) {
 nodes { id path line originalLine comments(first:20,after:$repliesAfter) { ${comments} } } ${pageInfo} }
 } }
}`;
const timelinePage = z.object({
  viewer: z.object({ id: z.string() }),
  repository: z.object({
    nameWithOwner: z.string(),
    pullRequest: z.object({
      number: z.int(),
      headRefOid: z.string(),
      baseRefOid: z.string(),
      comments: commentPage.optional(),
      reviews: connection(review).optional(),
      reviewThreads: connection(
        z.object({
          id: z.string(),
          path: z.string(),
          line: z.number().nullable(),
          originalLine: z.number().nullish(),
          comments: commentPage,
        }),
      ).optional(),
    }),
  }),
});
const position = z.string().max(750).nullable().optional();
const timelineCursor = z.strictObject({
  commentsAfter: position,
  reviewsAfter: position,
  threadsAfter: position,
  repliesAfter: position,
  thread: position,
});
function decodeCursor(encoded?: string): z.infer<typeof timelineCursor> {
  if (!encoded) return {};
  try {
    return timelineCursor.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString()));
  } catch {
    throw new WorkspaceError('SCHEMA_INVALID', 'Invalid timeline cursor');
  }
}
export async function readTimeline(
  gh: GhRunner,
  input: PullRequestTimelineQuery,
  clean: (value: string) => string,
) {
  const [owner, name] = input.expectedRepository.split('/');
  const cursors = decodeCursor(input.cursor);
  const args = ['-f', 'owner=' + owner, '-f', 'name=' + name, '-F', 'number=' + input.number];
  for (const [key, value] of Object.entries(cursors))
    if (value && key !== 'thread') args.push('-f', key + '=' + value);
  for (const key of ['comments', 'reviews', 'threads'] as const)
    args.push(
      '-F',
      'with' + key[0]!.toUpperCase() + key.slice(1) + '=' + (cursors[`${key}After`] !== null),
    );
  const result = await graph(gh, timelineQuery, args, timelinePage);
  const pr = result.repository.pullRequest;
  if (
    result.viewer.id !== input.expectedViewer ||
    result.repository.nameWithOwner.toLowerCase() !== input.expectedRepository.toLowerCase() ||
    pr.number !== input.number ||
    pr.headRefOid !== input.expectedHeadSha ||
    pr.baseRefOid !== input.expectedBaseSha
  )
    throw new WorkspaceError('REVISION_CONFLICT', 'The discussion target changed');
  const items: PullRequestTimeline['items'] = [];
  type Item = PullRequestTimeline['items'][number];
  function add(
    kind: Item['kind'],
    entry: z.infer<typeof note>,
    createdAt: string,
    meta: Partial<Item> = {},
  ) {
    if (entry.isMinimized) return;
    const url = clean(entry.url);
    items.push({
      kind,
      id: clean(entry.id),
      createdAt,
      author: entry.author ? clean(entry.author.login) : null,
      body: clean(entry.body),
      url: url.startsWith('https://github.com/')
        ? url
        : 'https://github.com/' + input.expectedRepository + '/pull/' + input.number,
      threadId: null,
      reviewState: null,
      path: null,
      line: null,
      ...meta,
    });
  }
  if (cursors.commentsAfter !== null) {
    if (!pr.comments) throw invalid();
    for (const item of pr.comments.nodes) if (item) add('comment', item, item.createdAt);
    cursors.commentsAfter = next(pr.comments);
  }
  if (cursors.reviewsAfter !== null) {
    if (!pr.reviews) throw invalid();
    for (const item of pr.reviews.nodes)
      if (item?.submittedAt)
        add('review', item, item.submittedAt, { reviewState: clean(item.state) });
    cursors.reviewsAfter = next(pr.reviews);
  }
  if (cursors.threadsAfter !== null) {
    if (!pr.reviewThreads) throw invalid();
    const thread = pr.reviewThreads.nodes[0];
    if (cursors.thread && thread?.id !== cursors.thread)
      throw new WorkspaceError('REVISION_CONFLICT', 'The review thread changed');
    if (thread) {
      for (const item of thread.comments.nodes)
        if (item)
          add('review_comment', item, item.createdAt, {
            threadId: clean(thread.id),
            path: clean(thread.path),
            line: thread.line ?? thread.originalLine ?? null,
          });
    }
    cursors.repliesAfter = thread ? next(thread.comments) : null;
    cursors.thread = cursors.repliesAfter && thread ? thread.id : null;
    if (!cursors.repliesAfter) cursors.threadsAfter = next(pr.reviewThreads);
  }
  const more =
    cursors.commentsAfter !== null ||
    cursors.reviewsAfter !== null ||
    cursors.threadsAfter !== null;
  const nextCursor = more ? Buffer.from(JSON.stringify(cursors)).toString('base64url') : null;
  if (nextCursor && nextCursor === input.cursor) throw invalid();
  return {
    items: items.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    nextCursor,
    truncated: more,
    reason: more ? 'more_items' : null,
  };
}

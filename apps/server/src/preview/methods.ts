import type { WorkspacePreview } from '@corral/client';
import {
  CaptureLaunch,
  type ChangedRegion,
  type Clock,
  canonicalJson,
  type ScreenAction,
  ScreenProposal,
  type WorkspaceRef,
} from '@corral/contracts';
import {
  isSecretName,
  redactCredentials,
  redactPortableText,
  validatedReplayScreens,
} from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import type { McpClient } from '@earendil-works/pi-mcp';
import { suggestedLaunch } from '../repo-config/suggested-command.ts';

export type PreviewTrace = { route: string; page: string; actions: ScreenAction[] };
type Owner = { runId: string; executionId: string; attemptNo: number; workspaceRef?: WorkspaceRef };
type Result = Awaited<ReturnType<McpClient['callTool']>>;

const sensitive =
  /(?:^|[\s/_.:=-])(?:auth(?:entication|orization)?|oauth2?|sso|log[ _-]?(?:in|out)|sign[ _-]?(?:in|up|out)|callback|reset|password|passwd|passcode|bearer|cookies?|(?:access|refresh|session|id)?token|session(?:id|key)|secrets?|credentials?|(?:api|private)[ _-]?key|otp|mfa)(?:[\s/_.:=-]|$)/i;

function localRoute(path: string) {
  if (/[?#]/.test(path) || !ScreenProposal.shape.route.safeParse(path).success) return;
  const decoded = decodeURIComponent(path);
  if (sensitive.test(decoded) || isSecretName(decoded) || redactCredentials(decoded) !== decoded)
    return;
  return path;
}

export function initialTrace(path: string, origin: string): PreviewTrace | undefined {
  const route = localRoute(path.startsWith(`${origin}/`) ? path.slice(origin.length) : path);
  if (route) return { route, page: new URL(route, origin).pathname, actions: [] };
}

function header(result: Result, origin: string) {
  const first = result.content[0];
  if (result.isError || first?.type !== 'text' || typeof first.text !== 'string') return;
  const text = first.text;
  const url = /^### Page\n- Page URL: (\S+)(?:\n|$)/.exec(text)?.[1];
  if (
    !url?.startsWith(`${origin}/`) ||
    /^(?:- (?:Page status|HTTP status):|### Modal state|### Error|- Downloading file )/m.test(text)
  )
    return;
  return localRoute(url.slice(origin.length));
}

export type PreviewFrame = {
  bytes?: Buffer;
  reason?: string;
  focusRegion?: ChangedRegion;
  visibleElements?: { role: string; name: string }[];
  current?: () => boolean;
};

export async function observeOwnedPage(
  client: McpClient,
  origin: string,
  screen: ScreenProposal,
  current: () => boolean,
): Promise<PreviewFrame | undefined> {
  if (!current()) return;
  const snapshot = await client.callTool('browser_snapshot', { boxes: true });
  const first = snapshot.content[0];
  if (
    !current() ||
    header(snapshot, origin) !== screen.route ||
    first?.type !== 'text' ||
    typeof first.text !== 'string'
  )
    return;
  const text = first.text;
  if (text.length > 128 * 1024 || sensitive.test(text) || redactCredentials(text) !== text) return;
  const elements = [
    ...text.matchAll(/^ *- ([a-zA-Z][\w-]*) "([^"[\]\p{Cc}\p{Cf}]{1,160})"([^\n]*)/gmu),
  ].flatMap(([, role, name, tail]) => {
    if (!role || !name || redactPortableText(name) !== name) return [];
    const box = /\[box=(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)\]/.exec(tail ?? '');
    return [{ role, name, box: box?.slice(1).map(Number) }];
  });
  const visibleElements = elements.slice(0, 24).map(({ role, name }) => ({ role, name }));
  const normalize = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  if (
    screen.ready &&
    'text' in screen.ready &&
    !normalize(text).includes(normalize(screen.ready.text))
  )
    return { reason: 'ready', visibleElements };
  let focusRegion: ChangedRegion | undefined;
  for (const target of [screen.ready, screen.focusTarget]) {
    if (!target || 'text' in target) continue;
    const same = elements.filter((e) => e.role === target.role);
    const exact = same.filter((e) => e.name === target.name);
    const hits = exact.length
      ? exact
      : same.filter((e) => normalize(e.name) === normalize(target.name));
    if (hits.length !== 1)
      return { reason: hits.length ? 'ambiguous' : 'missing', visibleElements };
    const box = hits[0]?.box;
    if (box?.length === 4 && box.every(Number.isFinite)) {
      const [x, y, width, height] = box.map(Math.round) as [number, number, number, number];
      if (width <= 0 || height <= 0 || x + width <= 0 || y + height <= 0)
        return { reason: 'offscreen', visibleElements };
      focusRegion = {
        x: Math.max(x, 0),
        y: Math.max(y, 0),
        width: width + Math.min(x, 0),
        height: height + Math.min(y, 0),
      };
    }
  }
  if (!current()) return;
  const shot = await client.callTool('browser_take_screenshot', { type: 'png' });
  const image = shot.content.find((part) => part.type === 'image');
  if (
    !current() ||
    shot.isError ||
    image?.type !== 'image' ||
    image.mimeType !== 'image/png' ||
    typeof image.data !== 'string' ||
    image.data.length > 4 * 1024 * 1024
  )
    return;
  const confirmation = await client.callTool('browser_snapshot', { boxes: true });
  if (!current() || header(confirmation, origin) !== screen.route) return;
  const last = confirmation.content[0];
  if (last?.type !== 'text' || last.text !== text) return { reason: 'unstable' };
  const bytes = Buffer.from(image.data, 'base64');
  if (focusRegion) {
    if (bytes.length < 24) return;
    focusRegion.width = Math.min(focusRegion.width, bytes.readUInt32BE(16) - focusRegion.x);
    focusRegion.height = Math.min(focusRegion.height, bytes.readUInt32BE(20) - focusRegion.y);
    if (focusRegion.width <= 0 || focusRegion.height <= 0)
      return { reason: 'offscreen', visibleElements };
  }
  return { bytes, focusRegion, current };
}

const replayableControls = [
  'details > summary:first-of-type:not([role])',
  'button:not([role]):not([form]):not([type=submit]):not([type=reset]):not(form *)',
  ':is([role=tab],[role=button],[role=menuitem]):not(input,textarea,select,a,[form],[contenteditable],form *)',
  'a[href^="/"]:not([role],[download],[target],[href^="//"],[href*="?"],[href*="#"])',
].join(', ');

function semanticTarget(result: Result, ref: string) {
  const first = result.content[0];
  if (first?.type !== 'text' || typeof first.text !== 'string') return;
  const snapshot = /^### Snapshot(?: r\d+)?\n```yaml\n([\s\S]*?)\n```(?:\n|$)/m.exec(
    first.text,
  )?.[1];
  if (!snapshot || snapshot.length > 128 * 1024) return;
  const lines = snapshot.split('\n');
  const tag = `[ref=${ref}]`;
  const hits = lines.filter((line) => line.includes(tag));
  if (hits.length !== 1 || !hits[0]) return;
  const match =
    /^ *- (button|tab|menuitem|link|generic) "([^"\\[\]\p{Cc}\p{Cf}]{1,160})"((?: \[[^\]]+\])*)/u.exec(
      hits[0],
    );
  if (!match?.[3]?.includes(tag)) return;
  const [, role, name] = match;
  if (
    !role ||
    !name ||
    sensitive.test(name) ||
    redactPortableText(name) !== name ||
    /\b(?:delete|remove|send|save|publish|submit|purchase|pay|checkout|install|download|upload|deploy|execute)\b|삭제|저장|전송|결제|로그인|비밀번호/i.test(
      name,
    )
  )
    return;
  if (lines.filter((line) => line.includes(`${role} "${name}"`)).length !== 1) return;
  return { role: role === 'generic' ? 'DisclosureTriangle' : role, name };
}

export async function observePreviewAction(
  client: McpClient,
  origin: string,
  trace: PreviewTrace | undefined,
  tool: string,
  args: Record<string, unknown>,
): Promise<PreviewTrace | undefined> {
  if (tool === 'browser_navigate' && typeof args.url === 'string')
    return initialTrace(args.url, origin);
  if (!trace || trace.actions.length >= 8 || (tool !== 'browser_click' && tool !== 'browser_hover'))
    return;
  const ref = args.target;
  if (
    typeof ref !== 'string' ||
    !/^(?:f\d{1,10})?e\d{1,10}$/.test(ref) ||
    (args.button !== undefined && args.button !== 'left') ||
    (args.doubleClick !== undefined && args.doubleClick !== false) ||
    (args.modifiers !== undefined && (!Array.isArray(args.modifiers) || args.modifiers.length))
  )
    return;
  const bodyWithControl = `locator("body").filter({ has: getByRef("${ref}").and(locator(${JSON.stringify(replayableControls)})) })`;
  const snapshot = await client
    .callTool('browser_snapshot', { target: bodyWithControl })
    .catch(() => null);
  if (!snapshot || header(snapshot, origin) !== trace.page) return;
  const control = semanticTarget(snapshot, ref);
  if (!control) return;
  const kind = tool === 'browser_click' ? 'click' : 'hover';
  return { ...trace, actions: [...trace.actions, { kind, ...control }] };
}

const localHost = /^(?:127\.0\.0\.1|0\.0\.0\.0|localhost|\$(?:HOST|\{HOST\}))$/;
const ambiguousListener =
  /\$|^-p\d|^--[\w-]*(?:port|host|bind|listen)(?:=|$)|(?:^|[=:,])(?:\d{4,}|localhost|(?:\d+\.){3}\d+)(?:$|[,:])/i;

function safeLaunch(command: string | null, cwd: string | null, port: number) {
  if (
    typeof command !== 'string' ||
    typeof cwd !== 'string' ||
    sensitive.test(cwd) ||
    redactCredentials(cwd) !== cwd ||
    (cwd !== '.' &&
      !cwd.split('/').every((part) => /^[\w-][\w.-]*$/.test(part) && !isSecretName(part)))
  )
    return;
  const withOwnedPort = command.replace(/ -p +(\d+)(?= |$)/g, (arg, value) =>
    value === String(port) ? ' -p $PORT' : arg,
  );
  let start: ReturnType<typeof suggestedLaunch>;
  try {
    start = suggestedLaunch(withOwnedPort);
  } catch {
    return;
  }
  const { executable, args } = start;
  if (isSecretName(executable) || sensitive.test([executable, ...args].join(' '))) return;
  let hasHost = false;
  let hasPort = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) return;
    const [, flag, inline] =
      /^(--port|-p|--host|--hostname|--bind|--listen)(?:=(.*))?$/.exec(arg) ?? [];
    if (!flag) {
      if (arg.split('=').some(isSecretName) || ambiguousListener.test(arg)) return;
      continue;
    }

    const value = inline ?? args[++i];
    if (!value) return;
    const portFlag = flag === '--port' || flag === '-p';
    const [host, listenerPort, extra] = portFlag ? [undefined, value] : value.split(':');
    if (
      extra !== undefined ||
      (!portFlag && (!host || hasHost || !localHost.test(host))) ||
      (listenerPort !== undefined &&
        (hasPort || (listenerPort !== String(port) && !/^\$(?:PORT|\{PORT\})$/.test(listenerPort))))
    )
      return;
    hasHost ||= !!host;
    hasPort ||= !!listenerPort;
    const replacement = portFlag ? '$PORT' : listenerPort ? '$HOST:$PORT' : '$HOST';
    args[i] = inline === undefined ? replacement : `${flag}=${replacement}`;
  }
  const launch = CaptureLaunch.safeParse({ command: [executable, ...args].join(' '), cwd });
  return launch.success ? launch.data : undefined;
}

export function recordPreviewMethod(
  proof: { db: Db; clock: Clock },
  owner: Owner,
  lease: WorkspacePreview,
  trace: PreviewTrace,
  result?: Result,
): PreviewTrace | undefined {
  const { db, clock } = proof;
  const { runId, executionId, attemptNo, workspaceRef } = owner;
  const { sessionId, operationId, port, origin } = lease;
  if (
    !operationId ||
    !port ||
    lease.runId !== runId ||
    lease.kind !== 'service' ||
    lease.state !== 'ready' ||
    (workspaceRef &&
      (workspaceRef.kind !== 'session_paddock' || workspaceRef.sessionId !== sessionId))
  )
    return;
  const page = result ? header(result, origin) : trace.page;
  if (!page || (!trace.actions.length && page !== trace.page)) return;
  const screen = validatedReplayScreens({
    screens: [
      {
        route: trace.route,
        ...(trace.actions.length ? { actions: trace.actions } : {}),
        focus: '미리보기 화면',
        reason: '에이전트가 작업 중 미리보기에서 연 화면입니다.',
        files: [],
      },
    ],
  })?.screens[0];
  if (!screen) return;
  const plan = db
    .prepare<
      [string, string, string, string, number],
      { command: string | null; cwd: string | null }
    >(
      `SELECT CASE WHEN json_type(c.plan_json,'$.requiredSecretEnvVars') IS NULL
            THEN json_extract(c.plan_json,'$.command') END AS command, json_extract(c.plan_json,'$.cwd') AS cwd
     FROM runs r JOIN command_operations c ON c.run_id=r.id AND c.session_id=r.session_id
     JOIN json_each(r.projection_json,'$.executions') e ON e.key=json_extract(c.owner_json,'$.executionId')
     WHERE r.id=? AND r.session_id=? AND c.id=? AND e.key=? AND json_extract(e.value,'$.attemptNo')=?
       AND r.status='running' AND coalesce(json_extract(r.snapshot_json,'$.aside'),0)=0
       AND json_extract(e.value,'$.status')='active' AND json_extract(e.value,'$.purpose')='main'
       AND json_extract(c.owner_json,'$.runId')=r.id AND json_extract(c.owner_json,'$.sessionId')=r.session_id
       AND json_extract(c.owner_json,'$.attemptNo')=json_extract(e.value,'$.attemptNo')
       AND json_extract(c.plan_json,'$.operationId')=c.id AND json_extract(c.plan_json,'$.sessionId')=r.session_id
       AND c.state='running' AND json_extract(c.plan_json,'$.mode')='service'
       AND json_extract(c.plan_json,'$.workspaceRef.kind')='session_paddock'
       AND json_extract(c.plan_json,'$.workspaceRef.sessionId')=r.session_id`,
    )
    .get(runId, sessionId, operationId, executionId, attemptNo);
  if (!plan) return;
  const launch = safeLaunch(plan.command, plan.cwd, port);
  const method = canonicalJson({ screen, ...(launch && { launch }) });
  db.transaction(() => {
    db.prepare('DELETE FROM proof_run_preview_methods WHERE run_id=? AND method_json=?').run(
      runId,
      method,
    );
    db.prepare(
      'INSERT INTO proof_run_preview_methods(run_id,session_id,method_json,recorded_at) VALUES(?,?,?,?)',
    ).run(runId, sessionId, method, clock.nowIso());
    db.prepare(`DELETE FROM proof_run_preview_methods WHERE id IN (
      SELECT id FROM proof_run_preview_methods WHERE run_id=? ORDER BY id DESC LIMIT -1 OFFSET 16)`).run(
      runId,
    );
  })();
  return { ...trace, page };
}

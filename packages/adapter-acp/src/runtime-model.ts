import { ExternalPlan, type ExternalToolKind, isAcpReadOnlyMode } from '@corral/contracts';
import type { SessionConfigOption } from './acp-schema.ts';
import {
  type AcpChangedPaths,
  acpChangedPathsOfToolCall,
  mergeAcpChangedPaths,
  unknownRecord,
} from './client-policy.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  unknownRecord(value) !== undefined;

export interface AcpSessionMode {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
}

export interface AcpSessionModeState {
  readonly currentModeId: string;
  readonly availableModes: ReadonlyArray<AcpSessionMode>;
}

export type AcpToolCallStatus = 'pending' | 'inProgress' | 'completed' | 'failed';

export interface AcpToolCallState {
  readonly toolCallId: string;
  readonly kind?: string;
  readonly title?: string;
  readonly status?: AcpToolCallStatus;
  readonly command?: string;
  readonly rawInput?: unknown;
  readonly changedPaths?: AcpChangedPaths;
}

export interface AcpPermissionToolCallParams {
  readonly toolCallId?: unknown;
  readonly title?: unknown;
  readonly kind?: unknown;
  readonly status?: unknown;
  readonly rawInput?: unknown;
  readonly content?: unknown;
  readonly locations?: unknown;
}

export interface AcpPermissionParams {
  readonly sessionId?: unknown;
  readonly options?: unknown;
  readonly toolCall: AcpPermissionToolCallParams;
}

export interface AcpPermissionRequest {
  readonly kind: string | 'unknown';
  readonly command?: string;
  readonly toolCall?: AcpToolCallState;
}

export type AcpParsedSessionEvent =
  | { readonly _tag: 'ModeChanged'; readonly modeId: string }
  | { readonly _tag: 'ConfigOptionsUpdated'; readonly configOptions: ReadonlyArray<unknown> }
  | { readonly _tag: 'ToolCallUpdated'; readonly toolCall: AcpToolCallState }
  | { readonly _tag: 'PlanUpdated'; readonly items: ExternalPlan }
  | { readonly _tag: 'ContentDelta'; readonly text: string }
  | { readonly _tag: 'ThoughtDelta' }
  | { readonly _tag: 'UsageUpdated'; readonly usedTokens: number }
  | { readonly _tag: 'UnknownUpdate'; readonly updateType: string };

const MAX_ACP_CONTENT_TEXT_LENGTH = 65_536;

const boundedContentText = (value: string): string => value.slice(0, MAX_ACP_CONTENT_TEXT_LENGTH);

const boundedContentMetadata = (value: unknown, maximumLength: number): string =>
  (typeof value === 'string' ? value : '').trim().slice(0, maximumLength);

export function acpContentBlockDisplayText(content: unknown): string | undefined {
  const block = unknownRecord(content);
  switch (block?.type) {
    case 'text':
      return typeof block.text === 'string' ? boundedContentText(block.text) : undefined;
    case 'resource_link': {
      const label =
        boundedContentMetadata(block.title, 512) ||
        boundedContentMetadata(block.name, 512) ||
        'resource';
      const description = boundedContentMetadata(block.description, 2_048);
      return description ? `${label}: ${description}` : label;
    }
    case 'resource': {
      const resource = unknownRecord(block.resource);
      return typeof resource?.text === 'string' ? boundedContentText(resource.text) : undefined;
    }
    default:
      return undefined;
  }
}

export function findModelConfigOption(
  configOptions: ReadonlyArray<SessionConfigOption> | null | undefined,
): Extract<SessionConfigOption, { readonly type: 'select' }> | undefined {
  return configOptions?.find(
    (option): option is Extract<SessionConfigOption, { readonly type: 'select' }> =>
      option.category === 'model' && option.type === 'select' && option.id.trim().length > 0,
  );
}

export function parseSessionModeState(sessionResponse: {
  readonly modes?: unknown;
  readonly configOptions?: unknown;
}): AcpSessionModeState | undefined {
  const modeConfig = Array.isArray(sessionResponse.configOptions)
    ? sessionResponse.configOptions
        .map(unknownRecord)
        .find((option) => option?.category === 'mode' && option.type === 'select')
    : undefined;
  const modes =
    unknownRecord(sessionResponse.modes) ??
    (modeConfig !== undefined && Array.isArray(modeConfig.options)
      ? {
          currentModeId: modeConfig.currentValue,
          availableModes: modeConfig.options
            .flatMap((option) => {
              const group = unknownRecord(option);
              return Array.isArray(group?.options) ? group.options : [option];
            })
            .map((option) => {
              const choice = unknownRecord(option);
              return { id: choice?.value, name: choice?.name, description: choice?.description };
            }),
        }
      : undefined);
  if (!modes || typeof modes.currentModeId !== 'string' || !Array.isArray(modes.availableModes))
    return undefined;
  const currentModeId = modes.currentModeId.trim();
  if (!currentModeId) {
    return undefined;
  }
  const availableModes: Array<AcpSessionMode> = [];
  for (const entry of modes.availableModes) {
    const mode = unknownRecord(entry);
    const id = typeof mode?.id === 'string' ? mode.id.trim() : '';
    const name = typeof mode?.name === 'string' ? mode.name.trim() : '';
    if (!id || !name) {
      continue;
    }
    const description =
      typeof mode?.description === 'string' ? mode.description.trim() || undefined : undefined;
    availableModes.push(description !== undefined ? { id, name, description } : { id, name });
  }
  if (availableModes.length === 0) {
    return undefined;
  }
  return { currentModeId, availableModes };
}

export function readOnlyModeId(
  modes: AcpSessionModeState | undefined,
  strict = false,
): string | undefined {
  const available = modes?.availableModes;
  return (
    available?.find((mode) => isAcpReadOnlyMode(mode.id))?.id ??
    (strict ? undefined : available?.find((mode) => mode.id.toLowerCase() === 'plan')?.id)
  );
}

function normalizeToolCallStatus(
  raw: unknown,
  fallback?: AcpToolCallStatus,
): AcpToolCallStatus | undefined {
  switch (raw) {
    case 'pending':
      return 'pending';
    case 'in_progress':
    case 'inProgress':
      return 'inProgress';
    case 'completed':
      return 'completed';
    case 'failed':
    case 'cancelled':
      return 'failed';
    default:
      return fallback;
  }
}

function normalizeCommandValue(value: unknown, verbatim = false): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return verbatim ? value : value.trim();
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const parts: Array<string> = [];
  for (const entry of value) {
    if (typeof entry === 'string') {
      const part = entry.trim();
      if (part.length > 0) {
        parts.push(verbatim ? entry : part);
      }
    }
  }
  return parts.length > 0 ? parts.join(' ') : undefined;
}

function extractCommandFromTitle(title: string | undefined, verbatim = false): string | undefined {
  if (!title) {
    return undefined;
  }
  const command = /`([^`]+)`/.exec(title)?.[1];
  if (!command?.trim()) return undefined;
  return verbatim ? command : command.trim();
}

function extractToolCallCommand(
  rawInput: unknown,
  title: string | undefined,
  kind: string | undefined,
  verbatim = false,
): string | undefined {
  if (isRecord(rawInput)) {
    const directCommand = normalizeCommandValue(rawInput.command, verbatim);
    if (directCommand) {
      return directCommand;
    }
    const executable = typeof rawInput.executable === 'string' ? rawInput.executable.trim() : '';
    const args = normalizeCommandValue(rawInput.args, verbatim);
    if (executable && args) {
      return `${executable} ${args}`;
    }
    if (executable) {
      return executable;
    }
  }
  if (kind !== 'execute') {
    return undefined;
  }
  return extractCommandFromTitle(title, verbatim);
}

function normalizeToolKind(kind: unknown): string | undefined {
  return typeof kind === 'string' && kind.trim().length > 0 ? kind.trim() : undefined;
}

const EXTERNAL_TOOL_KINDS: ReadonlySet<string> = new Set([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
]);

export function externalToolKind(kind: string | undefined): ExternalToolKind {
  return kind !== undefined && EXTERNAL_TOOL_KINDS.has(kind) ? (kind as ExternalToolKind) : 'other';
}

function makeToolCallState(
  input: AcpPermissionToolCallParams,
  options?: { readonly fallbackStatus?: AcpToolCallStatus },
): AcpToolCallState | undefined {
  const toolCallId = typeof input.toolCallId === 'string' ? input.toolCallId.trim() : '';
  if (!toolCallId) {
    return undefined;
  }
  const title = typeof input.title === 'string' ? input.title.trim() || undefined : undefined;
  const kind = normalizeToolKind(input.kind);
  const command = extractToolCallCommand(input.rawInput, title, kind);
  const status = normalizeToolCallStatus(input.status, options?.fallbackStatus);
  return {
    toolCallId,
    ...(kind ? { kind } : {}),
    ...(title ? { title } : {}),
    ...(status ? { status } : {}),
    ...(command ? { command } : {}),
    ...(input.rawInput !== undefined && input.rawInput !== null
      ? { rawInput: input.rawInput }
      : {}),
    ...changedPathsField(acpChangedPathsOfToolCall(input)),
  };
}

function changedPathsField(changedPaths: AcpChangedPaths): Pick<AcpToolCallState, 'changedPaths'> {
  return changedPaths === 'unknown' || changedPaths.length > 0 ? { changedPaths } : {};
}

export function mergeToolCallState(
  previous: AcpToolCallState | undefined,
  next: AcpToolCallState,
): AcpToolCallState {
  const kind = next.kind ?? previous?.kind;
  const title = next.title ?? previous?.title;
  const status = next.status ?? previous?.status;
  const command = next.command ?? previous?.command;
  const rawInput = next.rawInput ?? previous?.rawInput;
  return {
    toolCallId: next.toolCallId,
    ...(kind ? { kind } : {}),
    ...(title ? { title } : {}),
    ...(status ? { status } : {}),
    ...(command ? { command } : {}),
    ...(rawInput !== undefined ? { rawInput } : {}),
    ...changedPathsField(mergeAcpChangedPaths(previous?.changedPaths, next.changedPaths)),
  };
}

export function withTrackedPermissionToolCall(
  params: AcpPermissionParams,
  tracked: AcpToolCallState | undefined,
): AcpPermissionParams {
  if (tracked === undefined) return params;
  const { title, kind, rawInput } = params.toolCall;
  return {
    ...params,
    toolCall: {
      ...params.toolCall,
      ...(title === undefined && tracked.title !== undefined ? { title: tracked.title } : {}),
      ...(kind === undefined && tracked.kind === 'execute' ? { kind: 'execute' as const } : {}),
      ...(rawInput === undefined && tracked.rawInput !== undefined
        ? { rawInput: tracked.rawInput }
        : {}),
    },
  };
}

const UNREADABLE_LOCATION = { path: '' };

export function withTrackedChangedPaths(
  params: AcpPermissionParams,
  tracked: AcpToolCallState | undefined,
): AcpPermissionParams {
  const seen = tracked?.changedPaths;
  if (seen === undefined || (seen !== 'unknown' && seen.length === 0)) return params;
  const own: unknown = params.toolCall.locations;
  const locations =
    seen === 'unknown' || (own !== undefined && own !== null && !Array.isArray(own))
      ? [UNREADABLE_LOCATION]
      : [...(Array.isArray(own) ? own : []), ...seen.map((path) => ({ path }))];
  return { ...params, toolCall: { ...params.toolCall, locations } };
}

const TOOL_CALL_SESSION_UPDATES: ReadonlySet<unknown> = new Set([
  'tool_call',
  'tool_call_update',
  'tool_call_content_chunk',
]);

export function unreadToolCallUpdate(
  method: string,
  payload: unknown,
): { readonly sessionId?: string; readonly toolCallId?: string } | undefined {
  if (method !== 'session/update') return undefined;
  const update = isRecord(payload) ? payload.update : undefined;
  const kind = isRecord(update) ? update.sessionUpdate : undefined;
  if (typeof kind === 'string' && !TOOL_CALL_SESSION_UPDATES.has(kind)) return undefined;
  const sessionId = isRecord(payload) ? payload.sessionId : undefined;
  const toolCallId = isRecord(update) ? update.toolCallId : undefined;
  return {
    ...(typeof sessionId === 'string' && sessionId.length > 0 ? { sessionId } : {}),
    ...(typeof toolCallId === 'string' && toolCallId.length > 0 ? { toolCallId } : {}),
  };
}

const MAX_UNREAD_TOOL_CALLS = 4096;

export interface AcpUnreadToolCalls {
  readonly add: (
    unread: { readonly sessionId?: string; readonly toolCallId?: string },
    trackedToolCallIds: Iterable<string>,
  ) => void;
  readonly has: (sessionId: string, toolCallId: string) => boolean;
}

export function makeAcpUnreadToolCalls(): AcpUnreadToolCalls {
  const ANY_SESSION = Symbol('any session');
  const bySession = new Map<string | typeof ANY_SESSION, Set<string>>();
  let size = 0;
  return {
    add: (unread, trackedToolCallIds) => {
      const session = unread.sessionId ?? ANY_SESSION;
      const ids = bySession.get(session) ?? new Set<string>();
      bySession.set(session, ids);
      for (const id of unread.toolCallId === undefined ? trackedToolCallIds : [unread.toolCallId]) {
        if (ids.has(id)) continue;
        if (size < MAX_UNREAD_TOOL_CALLS) ids.add(id);
        size += 1;
      }
    },
    has: (sessionId, toolCallId) =>
      size > MAX_UNREAD_TOOL_CALLS ||
      bySession.get(sessionId)?.has(toolCallId) === true ||
      bySession.get(ANY_SESSION)?.has(toolCallId) === true,
  };
}

export function withUnknownChangedPaths(
  tracked: AcpToolCallState | undefined,
  toolCallId: string,
): AcpToolCallState {
  return { ...(tracked ?? { toolCallId }), changedPaths: 'unknown' };
}

export function parsePermissionRequest(params: AcpPermissionParams): AcpPermissionRequest {
  const toolCall = makeToolCallState(params.toolCall, { fallbackStatus: 'pending' });
  const kind = normalizeToolKind(params.toolCall.kind) ?? 'unknown';
  const sentTitle = typeof params.toolCall.title === 'string' ? params.toolCall.title : undefined;
  const command =
    toolCall?.command === undefined
      ? undefined
      : (extractToolCallCommand(params.toolCall.rawInput, sentTitle, toolCall.kind, true) ??
        toolCall.command);
  return {
    kind,
    ...(command ? { command } : {}),
    ...(toolCall ? { toolCall } : {}),
  };
}

const optionalString = (value: unknown) =>
  value === undefined || value === null || typeof value === 'string';

function readableToolCallUpdate(update: Record<string, unknown>): boolean {
  return (
    typeof update.toolCallId === 'string' &&
    update.toolCallId.trim().length > 0 &&
    optionalString(update.kind) &&
    optionalString(update.status) &&
    optionalString(update.title) &&
    (update.locations === undefined ||
      update.locations === null ||
      (Array.isArray(update.locations) && update.locations.every(isRecord))) &&
    (update.content === undefined ||
      update.content === null ||
      (Array.isArray(update.content) && update.content.every(isRecord)))
  );
}

export function parseTurnUsage(value: unknown) {
  const report = unknownRecord(value);
  const count = (entry: unknown) =>
    typeof entry === 'number' && Number.isSafeInteger(entry) && entry >= 0 ? entry : null;
  const input = count(report?.inputTokens);
  const outputTokens = count(report?.outputTokens);
  const totalTokens = count(report?.totalTokens);
  const read = count(report?.cachedReadTokens);
  const write = count(report?.cachedWriteTokens);
  const thought = count(report?.thoughtTokens);
  const expanded = input === null ? null : count(input + (read ?? 0) + (write ?? 0));
  const inputTokens =
    expanded !== null && outputTokens !== null && expanded + outputTokens === totalTokens
      ? expanded
      : input;
  const subset = (part: number | null, whole: number | null) =>
    part !== null && whole !== null && part > whole ? null : part;
  const raw = {
    inputTokens: input,
    outputTokens,
    totalTokens,
    cachedReadTokens: read,
    cachedWriteTokens: write,
    thoughtTokens: thought,
  };
  return {
    turn: { inputTokens: input, outputTokens, totalTokens },
    usage: {
      inputTokens,
      outputTokens,
      cachedInputTokens: subset(read, inputTokens),
      reasoningTokens: subset(thought, outputTokens),
    },
    rawUsage: Object.fromEntries(Object.entries(raw).filter(([, n]) => n !== null)),
  };
}

export function parseSessionUpdateEvent(params: unknown): {
  readonly modeId?: string;
  readonly unread?: { readonly sessionId?: string; readonly toolCallId?: string };
  readonly events: ReadonlyArray<AcpParsedSessionEvent>;
} {
  const upd = unknownRecord(unknownRecord(params)?.update);
  const events: Array<AcpParsedSessionEvent> = [];
  let modeId: string | undefined;
  const unreadable = () => {
    const unread = unreadToolCallUpdate('session/update', params);
    return { ...(unread === undefined ? {} : { unread }), events };
  };
  if (upd === undefined) return unreadable();

  switch (upd.sessionUpdate) {
    case 'config_option_update': {
      if (!Array.isArray(upd.configOptions)) break;
      const modes = parseSessionModeState({ configOptions: upd.configOptions });
      if (modes !== undefined) {
        modeId = modes.currentModeId;
        events.push({ _tag: 'ModeChanged', modeId });
      }
      events.push({ _tag: 'ConfigOptionsUpdated', configOptions: upd.configOptions });
      break;
    }
    case 'current_mode_update': {
      if (typeof upd.currentModeId !== 'string') break;
      modeId = upd.currentModeId === '' ? '' : upd.currentModeId.trim() || undefined;
      if (modeId) {
        events.push({ _tag: 'ModeChanged', modeId });
      }
      break;
    }
    case 'tool_call':
    case 'tool_call_update': {
      if (!readableToolCallUpdate(upd)) return unreadable();
      const toolCall = makeToolCallState(
        upd,
        upd.sessionUpdate === 'tool_call' ? { fallbackStatus: 'pending' } : undefined,
      );
      if (toolCall) {
        events.push({ _tag: 'ToolCallUpdated', toolCall });
      }
      break;
    }
    case 'agent_message_chunk': {
      const text = acpContentBlockDisplayText(upd.content);
      if (text !== undefined && text.length > 0) {
        events.push({ _tag: 'ContentDelta', text });
      }
      break;
    }
    case 'agent_thought_chunk': {
      events.push({ _tag: 'ThoughtDelta' });
      break;
    }
    case 'usage_update': {
      if (typeof upd.used === 'number' && Number.isFinite(upd.used)) {
        events.push({ _tag: 'UsageUpdated', usedTokens: upd.used });
      }
      break;
    }
    case 'plan':
    case 'plan_update': {
      if (!Array.isArray(upd.entries) || upd.entries.length > 20) break;
      const parsed = ExternalPlan.safeParse(
        upd.entries.map((entry) => {
          const item = unknownRecord(entry);
          return { title: item?.content, status: item?.status };
        }),
      );
      if (parsed.success) events.push({ _tag: 'PlanUpdated', items: parsed.data });
      break;
    }
    case 'available_commands_update':
    case 'plan_removed':
    case 'user_message_chunk':
    case 'session_info_update':
    case 'compaction_update':
    case 'compaction_summary_chunk':
    case 'notice':
      break;
    default:
      if (typeof upd.sessionUpdate !== 'string') return unreadable();
      events.push({
        _tag: 'UnknownUpdate',
        updateType: boundedContentMetadata(upd.sessionUpdate, 128) || 'unknown',
      });
      break;
  }

  return { ...(modeId !== undefined ? { modeId } : {}), events };
}

import type { ExternalTurnView } from '@corral/contracts';
import { canReadArtifactBody, type RunProjection } from '@corral/core';
import { type ReactNode, useId, useRef, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { type AssembledMessage, assembledMessages } from '../run/assembled-context.ts';
import type { RequestInputs, RequestSkill } from '../run/request-inputs.ts';
import type { TraceCall } from '../run/trace.ts';
import type { TranscriptEntry } from '../run/transcript.ts';
import { CopyTextButton } from './CopyTextButton.tsx';
import { Badge, Button, Collapse, cn, DisclosureChevron, focusRing, fontWeights } from './index.ts';
import { ReasoningLevelLabel, ReasoningSummary } from './ReasoningSummary.tsx';
import { useReleasedWords } from './RunObservation.tsx';
import { TextAction } from './TextAction.tsx';

type RequestEntry = Extract<TranscriptEntry, { kind: 'request' }>;
type Text = ReturnType<typeof useTranslations<'RequestInputs'>>;

export type ReadSkillBody = (key: { resourceHash: string; entry: string }) => Promise<string>;
export type ReadCheckpointContext = (
  checkpointId: string,
) => Promise<Record<string, unknown>[] | null>;

type ContextRead =
  | { state: 'loading' }
  | { state: 'ready'; messages: AssembledMessage[] }
  | { state: 'gone' }
  | { state: 'failed' };

const kilo = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(value < 100_000 ? 1 : 0)}k` : String(value);

const bytes = (value: number) =>
  value >= 1024 ? `${(value / 1024).toFixed(value < 10_240 ? 1 : 0)} KB` : `${value} B`;

const signed = (value: number) => `${value < 0 ? '−' : '+'}${kilo(Math.abs(value))}`;

async function sha256Hex(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const SECTION_NAMES = new Set([
  'corral_operating_rules',
  'corral_tools_policy',
  'corral_safety',
  'corral_project_context',
  'corral_mandatory_skills',
  'corral_assignment',
  'corral_output_contract',
  'corral_state',
  'preamble',
  'cwd',
]);

const PART_FILL: Record<string, string> = {
  messages: 'bg-foreground',
  instructions: 'bg-foreground/75',
  system_prompt: 'bg-foreground/55',
  system_tools: 'bg-foreground/30',
  mcp_tools: 'bg-foreground/30',
  skills: 'bg-success',
  memory_files: 'bg-warning',
  other: 'bg-foreground/20',
};

export function ExternalTurns({ turns }: { turns: readonly ExternalTurnView[] }) {
  const r = useTranslations('RequestInputs');
  const format = useFormatter();
  const tokens = (value: number | null) =>
    value === null ? r('external.notReported') : format.number(value);
  return turns.map((turn) => (
    // biome-ignore lint/a11y/useSemanticElements: A read-only group of reported facts, not form fields.
    <section
      key={`${turn.executionId}:${turn.attemptNo}`}
      role="group"
      aria-label={r('external.label')}
      data-external-turn={turn.attemptNo}
      className="flex flex-col gap-1 border-l border-dashed border-border pl-3 text-caption"
    >
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-foreground" style={{ fontVariationSettings: fontWeights.semibold }}>
          {r('external.label')}
        </span>
        <span className="text-muted-foreground">
          {r('external.attempt', { attempt: turn.attemptNo })}
        </span>
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-muted-foreground">
        <dt>{r('external.notObserved')}</dt>
        <dd>
          <ul className="flex flex-wrap gap-x-2">
            {turn.unobserved.map((part) => (
              <li key={part}>{r(`external.unobserved.${part}`)}</li>
            ))}
          </ul>
        </dd>
        <dt>{r('external.input')}</dt>
        <dd className="tabular-nums">{tokens(turn.inputTokens)}</dd>
        <dt>{r('external.output')}</dt>
        <dd className="tabular-nums">{tokens(turn.outputTokens)}</dd>
        <dt>{r('external.total')}</dt>
        <dd className="tabular-nums">{tokens(turn.totalTokens)}</dd>
      </dl>
    </section>
  ));
}

export function RequestLine({
  entry,
  inputs,
  projection,
  live,
  onOpenArtifact,
  readSkillBody,
  readContext,
  releasedAt,
  onTimePoint,
}: {
  entry: RequestEntry;
  inputs: RequestInputs | undefined;
  projection: RunProjection | null;
  live?: RunProjection | null | undefined;
  onOpenArtifact?: ((artifactVersionId: string) => void) | undefined;
  readSkillBody?: ReadSkillBody | undefined;
  readContext?: ReadCheckpointContext | undefined;
  releasedAt?: string | null | undefined;
  onTimePoint?: (() => void) | undefined;
}) {
  const t = useTranslations('Transcript');
  const r = useTranslations('RequestInputs');
  const released = useReleasedWords();
  const id = useId();
  const contextId = useId();
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(false);
  const [context, setContext] = useState<ContextRead | null>(null);
  const asked = useRef(0);
  const checkpointId = readContext ? entry.checkpointId : null;
  const toggleContext = () => {
    const ask = ++asked.current;
    if (context || !checkpointId || !readContext) return setContext(null);
    setContext({ state: 'loading' });
    readContext(checkpointId).then(
      (messages) => {
        if (ask === asked.current)
          setContext(
            messages
              ? { state: 'ready', messages: assembledMessages(messages) }
              : { state: 'gone' },
          );
      },
      () => {
        if (ask === asked.current) setContext({ state: 'failed' });
      },
    );
  };
  const actions =
    checkpointId || onTimePoint ? (
      <span className="ml-auto flex shrink-0 flex-wrap items-center gap-1">
        {checkpointId ? (
          releasedAt ? (
            <span className="px-1.5 text-muted-foreground">
              {r('assembledContext')} · <span>{released(releasedAt)}</span>
            </span>
          ) : (
            <TextAction
              aria-expanded={context !== null}
              aria-controls={contextId}
              onClick={toggleContext}
              size="inherit"
              className="px-1.5"
            >
              {r('assembledContext')}
            </TextAction>
          )
        ) : null}
        {onTimePoint ? (
          <TextAction onClick={onTimePoint} size="inherit" className="px-1.5">
            {r('timePoint')}
          </TextAction>
        ) : null}
      </span>
    ) : null;
  const contextPanel = context ? (
    <section
      id={contextId}
      aria-label={r('assembledContext')}
      className="mt-1 mb-2 ml-1 border-l border-border pl-3"
    >
      {context.state === 'loading' ? (
        <p role="status" className="text-muted-foreground">
          {r('contextLoading')}
        </p>
      ) : context.state === 'gone' ? (
        <p className="text-muted-foreground">{r('contextGone')}</p>
      ) : context.state === 'failed' ? (
        <p role="alert" className="text-muted-foreground">
          {r('contextFailed')}
        </p>
      ) : (
        <AssembledContext messages={context.messages} />
      )}
    </section>
  ) : null;
  const instructions = entry.directives.filter((item) => item.origin === 'user').length;
  const firsts = (
    <>{instructions > 0 ? <Badge>{t('withInstructions', { count: instructions })}</Badge> : null}</>
  );
  if (!inputs?.recorded)
    return (
      <div className="flex flex-col gap-1 text-caption text-muted-foreground">
        <p className="flex flex-wrap items-center gap-2">
          <span>{t('request', { no: entry.no })}</span>
          <ReasoningSummary call={entry} open={entry.open} />
          {firsts}
          {actions}
        </p>
        {contextPanel}
        {entry.no === 1 ? (
          <p>{r(projection?.mode === 'mock' ? 'noRecord.mock' : 'noRecord.runtime')}</p>
        ) : null}
      </div>
    );
  const tokens = inputs.size.usage?.usedTokens;
  return (
    <div data-request={entry.no} className="flex flex-col text-caption">
      <div className="flex flex-wrap items-center gap-x-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            setOpen(!open);
            setSeen(true);
          }}
          className={cn(
            '-mx-2 flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 rounded-sm px-2 py-1 text-left text-muted-foreground hover:bg-hover',
            focusRing,
          )}
        >
          <span
            className="text-foreground"
            style={{ fontVariationSettings: open ? fontWeights.semibold : fontWeights.normal }}
          >
            {t('request', { no: entry.no })}
          </span>
          {inputs.purpose && inputs.purpose !== 'turn' ? (
            <span>{r(`purpose.${inputs.purpose}`)}</span>
          ) : null}
          <ReasoningLevelLabel call={entry} open={entry.open} />
          {firsts}
          {inputs.fresh.skillBodies.length > 0 ? (
            <Badge>{r('skillBodies', { count: inputs.fresh.skillBodies.length })}</Badge>
          ) : null}
          <span className="ml-auto flex items-center gap-1.5 tabular-nums">
            {tokens === undefined ? null : r('tokens', { count: kilo(tokens) })}
            <DisclosureChevron open={open} />
          </span>
        </button>
        {actions}
      </div>
      {contextPanel}
      <Collapse id={id} open={open} hideWhenClosed>
        {seen ? (
          <div className="mt-1 mb-2 ml-1 border-l border-border pl-3">
            <RequestCarried
              call={entry}
              open={entry.open}
              inputs={inputs}
              projection={projection}
              live={live}
              onOpenArtifact={onOpenArtifact}
              readSkillBody={readSkillBody}
            />
          </div>
        ) : null}
      </Collapse>
    </div>
  );
}

export function RequestCarried({
  call,
  open,
  inputs,
  projection,
  live,
  onOpenArtifact,
  readSkillBody,
}: {
  call: Pick<RequestEntry, 'reasoning' | 'reasoningWire'>;
  open: boolean;
  inputs: RequestInputs;
  projection: RunProjection | null;
  live?: RunProjection | null | undefined;
  onOpenArtifact?: ((artifactVersionId: string) => void) | undefined;
  readSkillBody?: ReadSkillBody | undefined;
}) {
  const t = useTranslations('RequestInputs');
  const tt = useTranslations('Transcript');
  const later = inputs.changed !== null;
  const { request, role, criteria, directives, project } = inputs.instructions;
  const { material } = inputs;
  const toolNames = [...new Set(material.toolResults.map((tool) => tool.name))];
  const hasMaterial =
    material.versions.length +
      material.toolResults.length +
      material.texts +
      material.otherRefs +
      (material.conversationTurns ?? 0) >
    0;
  return (
    <div className="flex flex-col gap-3 text-caption">
      {inputs.changed ? <Changed inputs={inputs} t={t} /> : null}
      {inputs.comparison ? <TokenChanges comparison={inputs.comparison} /> : null}
      {request || role || criteria || directives.length || project ? (
        <Group label={t('group.instructions')}>
          {directives.map((directive) => (
            <Row
              key={directive.directiveId}
              quiet={later && directive.state !== 'first'}
              name={
                directive.origin === 'corral' ? (
                  tt('corralNote')
                ) : (
                  <span className="line-clamp-3 whitespace-pre-wrap break-words">
                    {directive.text}
                  </span>
                )
              }
              state={t(`directive.${directive.state}`, { no: directive.since })}
              tone={directive.state === 'first' ? 'fresh' : undefined}
            />
          ))}
          {request ? (
            <Row
              quiet={later}
              name={t('request')}
              state={bytes(request.bytes)}
              body={request.text}
            />
          ) : null}
          {role ? (
            <Row quiet={later} name={t('role')} state={bytes(role.bytes)} body={role.text} />
          ) : null}
          {project ? <ProjectFile inputs={inputs} /> : null}
          {criteria ? (
            criteria.changed ? (
              <Row quiet={later} name={t('criteriaChanged')} />
            ) : (
              <Row
                quiet={later}
                name={t('criteria', { count: criteria.lines.length })}
                body={criteria.lines.map((line) => `• ${line}`).join('\n')}
              />
            )
          ) : null}
        </Group>
      ) : null}
      {inputs.skills.length || inputs.otherSkills.count ? (
        <Group label={t('group.skills')}>
          {inputs.skills.map((skill) => (
            <SkillRow
              key={`${skill.name}:${skill.resourceHash}`}
              skill={skill}
              quiet={later && skill.state !== 'sent'}
              fresh={later && inputs.fresh.skillBodies.includes(skill.name)}
              readSkillBody={readSkillBody}
              t={t}
            />
          ))}
          {inputs.otherSkills.count ? (
            <Row
              quiet
              name={t('otherSkills', { count: inputs.otherSkills.count })}
              state={
                inputs.otherSkills.indexBytes === null
                  ? t('skill.listed')
                  : t('listSize', { size: bytes(inputs.otherSkills.indexBytes) })
              }
            />
          ) : null}
        </Group>
      ) : null}
      {hasMaterial ? (
        <Group label={t('group.material')}>
          {material.versions.map((versionId) => {
            const version = projection?.artifacts[versionId];
            const name = version
              ? t('version', { name: version.name, version: version.version })
              : versionId;
            const readable = canReadArtifactBody(live ?? projection, versionId);
            return (
              <Row
                key={versionId}
                quiet={later && !inputs.fresh.versions.includes(versionId)}
                name={
                  onOpenArtifact && readable ? (
                    <Button variant="ghost" onClick={() => onOpenArtifact(versionId)}>
                      {name}
                    </Button>
                  ) : (
                    name
                  )
                }
                state={readable ? undefined : t('released')}
              />
            );
          })}
          {material.toolResults.length ? (
            <Row
              quiet={later && inputs.fresh.toolResults === 0}
              name={t('toolResults', { count: material.toolResults.length })}
              state={toolNames.join(', ')}
            />
          ) : null}
          {material.texts ? (
            <Row quiet={later} name={t('texts', { count: material.texts })} />
          ) : null}
          {material.otherRefs ? (
            <Row quiet={later} name={t('otherRefs', { count: material.otherRefs })} />
          ) : null}
          {material.conversationTurns ? (
            <Row quiet={later} name={t('conversation', { count: material.conversationTurns })} />
          ) : null}
        </Group>
      ) : null}
      <ToolOutputs requests={[inputs]} />
      {inputs.corral.length ? (
        <Group label={t('group.corral')}>
          <Row
            quiet
            name={t('sections', { count: inputs.corral.length })}
            state={bytes(inputs.corral.reduce((sum, section) => sum + section.bytes, 0))}
            body={
              <ul className="flex flex-col gap-1">
                {inputs.corral.map((section) => (
                  <li key={section.name} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-foreground">
                      {SECTION_NAMES.has(section.name)
                        ? t(`section.${section.name}` as 'section.cwd')
                        : section.name}
                    </span>
                    <span className="tabular-nums">{bytes(section.bytes)}</span>
                    {section.name === 'corral_state' ? <span>{t('stateCarries')}</span> : null}
                  </li>
                ))}
                <li>{t('sectionsNote')}</li>
              </ul>
            }
          />
        </Group>
      ) : null}
      <Group label={t('group.size')}>
        <Size inputs={inputs} t={t} />
        <li>
          <ReasoningSummary call={call} open={open} />
        </li>
      </Group>
    </div>
  );
}

export function TraceRequestEvidence({
  requests,
  call,
}: {
  requests: readonly RequestInputs[];
  call: Pick<TraceCall, 'kind' | 'callId'>;
}) {
  const t = useTranslations('RequestInputs');
  if (call.kind === 'tool') return <ToolOutputs requests={requests} toolCallId={call.callId} />;
  const inputs = requests.find((request) => request.modelCallId === call.callId);
  if (!inputs?.recorded) return null;
  return (
    <>
      {inputs.comparison ? <TokenChanges comparison={inputs.comparison} /> : null}
      {inputs.instructions.project ? (
        <Group label={t('group.instructions')}>
          <ProjectFile inputs={inputs} />
        </Group>
      ) : null}
      <ToolOutputs requests={[inputs]} />
    </>
  );
}

function ProjectFile({ inputs }: { inputs: RequestInputs }) {
  const t = useTranslations('RequestInputs.project');
  const file = inputs.instructions.project;
  if (!file) return null;
  return (
    <Row
      name={
        <span className="wrap-anywhere">
          {file.source}
          {file.imported ? ` → ${file.imported}` : ''} · <code>{file.hash.slice(0, 12)}</code>
        </span>
      }
      state={[
        t('trusted'),
        t('bytes', { count: file.bytes }),
        file.estimatedTokens === undefined ? null : t('tokens', { count: file.estimatedTokens }),
        inputs.sent ? null : t('assembled'),
      ]
        .filter(Boolean)
        .join(' · ')}
      body={
        <div className="grid gap-1">
          <div className="flex items-center gap-2">
            <span>SHA-256</span>
            <CopyTextButton label={t('copy')} text={file.hash} code />
          </div>
          <code className="min-w-0 select-all wrap-anywhere font-mono text-foreground">
            {file.hash}
          </code>
          {file.estimatedTokens === undefined ? null : <p>{t('method')}</p>}
        </div>
      }
    />
  );
}

function ToolOutputs({
  requests,
  toolCallId,
}: {
  requests: readonly RequestInputs[];
  toolCallId?: string;
}) {
  const t = useTranslations('RequestInputs.toolOutput');
  const requestLabel = useTranslations('Transcript');
  const outputs = requests.flatMap(({ no, toolOutputs }) =>
    toolOutputs
      .filter((output) => !toolCallId || output.toolCallId === toolCallId)
      .map((output) => ({ no, output })),
  );
  const [first, ...others] = outputs;
  if (!first) return null;
  const item = ({ no, output }: (typeof outputs)[number]) => (
    <li key={`${no}:${output.toolCallId}`} className="grid min-w-0 gap-0.5 wrap-anywhere">
      <p>
        {toolCallId ? requestLabel('request', { no }) : output.name} · {t(output.kind)}
      </p>
      <p className="tabular-nums">
        {t('size', { before: output.originalBytes, after: output.projectedBytes })}
      </p>
      <p className="text-muted-foreground">
        <code>read_artifact · {output.toolCallId}</code>
        {toolCallId ? ` · ${output.resultRef}` : null}
      </p>
    </li>
  );
  return (
    <Group label={t('title')}>
      {item(first)}
      {others.length ? (
        <Row
          name={t(toolCallId ? 'moreRequests' : 'moreResults', { count: others.length })}
          body={<ul className="grid gap-2">{others.map(item)}</ul>}
        />
      ) : null}
    </Group>
  );
}

function TokenChanges({ comparison }: { comparison: NonNullable<RequestInputs['comparison']> }) {
  const t = useTranslations('RequestInputs.comparison');
  const format = useFormatter();
  const { estimated, reported, previousNo, compacted } = comparison;
  const { total, ...parts } = estimated;
  const title = t('title', { no: previousNo });
  const group = (label: string, values: typeof estimated | typeof reported) => (
    // biome-ignore lint/a11y/useSemanticElements: These are read-only counts, not form fields.
    <div role="group" aria-label={label} className="grid min-w-0 gap-1">
      <h5 className="text-muted-foreground">{label}</h5>
      <dl className="grid gap-0.5">
        {Object.entries(values).map(([key, value]) => (
          <div key={key} className="flex flex-wrap justify-between gap-x-2">
            <dt>{t(key as keyof typeof estimated | keyof typeof reported)}</dt>
            <dd className="ml-auto text-right tabular-nums">
              {value === 0
                ? key === 'total'
                  ? '0'
                  : t('sameSize')
                : `${value < 0 ? '−' : '+'}${format.number(Math.abs(value))}`}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
  return (
    <section aria-label={title} className="grid min-w-0 gap-2 text-caption">
      <h4 style={{ fontVariationSettings: fontWeights.semibold }}>{title}</h4>
      {compacted ? <p>{t('compacted')}</p> : null}
      {Object.keys(parts).length ? group(t('estimated'), { ...parts, total }) : null}
      {parts.addedMessages && parts.removedMessages ? (
        <p className="text-muted-foreground">{t('edited')}</p>
      ) : null}
      {Object.keys(reported).length ? group(t('reported'), reported) : null}
      {reported.cached !== undefined || reported.cacheWrite !== undefined ? (
        <p className="text-muted-foreground">{t('cacheNote')}</p>
      ) : null}
    </section>
  );
}

function Changed({ inputs, t }: { inputs: RequestInputs; t: Text }) {
  const changed = inputs.changed;
  if (!changed) return null;
  const first = inputs.instructions.directives.filter((item) => item.state === 'first').length;
  const parts = [
    first ? t('changed.directives', { count: first }) : null,
    inputs.fresh.skillBodies.length
      ? t('skillBodies', { count: inputs.fresh.skillBodies.length })
      : null,
    inputs.fresh.versions.length
      ? t('changed.versions', { count: inputs.fresh.versions.length })
      : null,
    !inputs.comparison && changed.messagesDelta
      ? t('changed.messages', { delta: signed(changed.messagesDelta) })
      : null,
    ...changed.sections.map((name) =>
      t('changed.section', {
        name: SECTION_NAMES.has(name)
          ? t(`section.${name}` as 'section.cwd')
          : name === 'corral_identity'
            ? t('role')
            : name === 'skills'
              ? t('skillList')
              : name === 'corral_project_instructions'
                ? t('project.trusted')
                : name,
      }),
    ),
  ].filter((part): part is string => part !== null);
  if (!parts.length && (inputs.comparison || changed.messagesDelta === null)) return null;
  const no = changed.previousNo ?? inputs.no - 1;
  return (
    <p data-request-changed className="text-foreground">
      {parts.length
        ? t('changed.line', { no, parts: parts.join(' · ') })
        : t('changed.none', { no })}
    </p>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-caption">
      <h4 className="w-28 max-w-full shrink-0 text-muted-foreground">{label}</h4>
      <ul className="flex min-w-[min(100%,14rem)] flex-1 flex-col gap-1">{children}</ul>
    </section>
  );
}

function Row({
  name,
  state,
  tone,
  quiet = false,
  body,
  onOpen,
}: {
  name: ReactNode;
  state?: ReactNode;
  tone?: 'fresh' | 'present' | 'warning' | undefined;
  quiet?: boolean;
  body?: ReactNode;
  onOpen?: () => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const line = (
    <>
      <span className={cn('min-w-0', quiet ? 'text-muted-foreground' : 'text-foreground')}>
        {name}
      </span>
      {state === undefined ? null : (
        <span
          className={cn(
            'tabular-nums',
            tone === 'fresh'
              ? 'text-success'
              : tone === 'warning'
                ? 'text-warning'
                : tone === 'present'
                  ? 'text-foreground'
                  : 'text-muted-foreground',
          )}
        >
          {state}
        </span>
      )}
    </>
  );
  if (body === undefined) return <li className="flex flex-wrap items-baseline gap-x-2">{line}</li>;
  return (
    <li className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
        className={cn(
          '-mx-1 flex flex-wrap items-baseline gap-x-2 rounded-sm px-1 text-left hover:bg-hover',
          focusRing,
        )}
      >
        {line}
        <DisclosureChevron open={open} className="self-center text-muted-foreground" />
      </button>
      <div id={id} hidden={!open} className="mt-1">
        {open ? (
          typeof body === 'string' ? (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-hover p-3 font-sans text-muted-foreground">
              {body}
            </pre>
          ) : (
            <div className="text-muted-foreground">{body}</div>
          )
        ) : null}
      </div>
    </li>
  );
}

function SkillRow({
  skill,
  quiet,
  fresh,
  readSkillBody,
  t,
}: {
  skill: RequestSkill;
  quiet: boolean;
  fresh: boolean;
  readSkillBody?: ReadSkillBody | undefined;
  t: Text;
}) {
  const [body, setBody] = useState<string | 'loading' | 'unavailable' | null>(null);
  const entry = skill.entry;
  const openable = !!readSkillBody && entry !== null && skill.bodyHash !== null;
  const state =
    skill.state === 'sent' && skill.bytes !== null
      ? `${t('skill.sent')} · ${bytes(skill.bytes)}`
      : t(`skill.${skill.state}`);
  return (
    <Row
      quiet={quiet}
      name={skill.name}
      state={state}
      tone={
        fresh
          ? 'fresh'
          : skill.state === 'sent'
            ? 'present'
            : skill.state === 'read_absent'
              ? 'warning'
              : undefined
      }
      {...(openable
        ? {
            body:
              body === null || body === 'loading'
                ? t('body.loading')
                : body === 'unavailable'
                  ? t('body.unavailable')
                  : body,
            onOpen: () => {
              if (body !== null && body !== 'unavailable') return;
              setBody('loading');
              readSkillBody({ resourceHash: skill.resourceHash, entry }).then(
                async (text) =>
                  setBody(
                    (await sha256Hex(text)) === skill.bodyHash?.replace(/^sha256:/, '')
                      ? text
                      : 'unavailable',
                  ),
                () => setBody('unavailable'),
              );
            },
          }
        : {})}
    />
  );
}

function Size({ inputs, t }: { inputs: RequestInputs; t: Text }) {
  const w = useTranslations('Widgets');
  const format = useFormatter();
  const { usage, stage, assembledBytes, sentBytes, provider } = inputs.size;
  const whole = usage?.coverage === 'request' && usage.completeness === 'complete';
  const parts = (usage?.parts.filter((part) => part.tokens > 0) ?? []).toSorted(
    (a, b) => b.tokens - a.tokens,
  );
  const total = parts.reduce((sum, part) => sum + part.tokens, 0);
  return (
    <>
      {whole && total > 0 ? (
        <li className="flex flex-col gap-1.5 pt-0.5">
          <span className="text-muted-foreground">{w('measurementFull')}</span>
          <span aria-hidden className="flex h-1.5 max-w-80 gap-px overflow-hidden rounded-full">
            {parts.map((part) => (
              <span
                key={part.category}
                className={PART_FILL[part.category] ?? 'bg-foreground/20'}
                style={{ width: `${(part.tokens / total) * 100}%` }}
              />
            ))}
          </span>
          <span className="flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
            {parts.map((part) => (
              <span key={part.category} className="flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn(
                    'size-1.5 rounded-full',
                    PART_FILL[part.category] ?? 'bg-foreground/20',
                  )}
                />
                {w(`category.${part.category}`)} {kilo(part.tokens)}
              </span>
            ))}
          </span>
        </li>
      ) : usage ? (
        <li className="text-muted-foreground">
          {t(stage === 'assembled' ? 'measured.assembled' : 'measured.partial')}
        </li>
      ) : null}
      <li className="flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
        {provider?.inputTokens == null ? null : (
          <span>
            {provider.cachedInputTokens == null || provider.cachedInputTokens > provider.inputTokens
              ? t('providerInput', { count: format.number(provider.inputTokens) })
              : t('provider', {
                  count: format.number(provider.inputTokens),
                  cached: format.number(provider.cachedInputTokens),
                })}
          </span>
        )}
        {assembledBytes === null ? null : (
          <span>{t('assembled', { size: bytes(assembledBytes) })}</span>
        )}
        {sentBytes === null ? null : <span>{t('sent', { size: bytes(sentBytes) })}</span>}
      </li>
    </>
  );
}

function AssembledContext({ messages }: { messages: AssembledMessage[] }) {
  const r = useTranslations('RequestInputs');
  return (
    <ol className="flex flex-col gap-2">
      {messages.map((message) => (
        <li key={message.key} className="flex min-w-0 flex-col gap-0.5">
          <p
            className="text-muted-foreground"
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {message.role === 'other'
              ? r('message.user')
              : message.role === 'toolResult' && message.toolName
                ? `${r('message.toolResult')} · ${message.toolName}`
                : r(`message.${message.role}`)}
          </p>
          {message.parts.map((part) =>
            part.kind === 'text' ? (
              <p key={part.key} className="whitespace-pre-wrap break-words">
                {part.text}
              </p>
            ) : part.kind === 'thinking' ? (
              <div key={part.key} className="flex flex-col text-muted-foreground">
                <span>{r('message.thinking')}</span>
                <p className="whitespace-pre-wrap break-words">{part.text}</p>
              </div>
            ) : part.kind === 'call' ? (
              <p
                key={part.key}
                className="flex flex-wrap items-baseline gap-1 text-muted-foreground"
              >
                <span>{r('message.toolCall')}</span>
                <code className="font-mono">{part.name}</code>
              </p>
            ) : (
              <p key={part.key} className="text-muted-foreground">
                {r('message.image')}
              </p>
            ),
          )}
        </li>
      ))}
    </ol>
  );
}

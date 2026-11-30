import type { EffectiveHarnessSnapshot, RoleSkillRef } from '@corral/contracts';
import { useTranslations } from 'use-intl';
import { useStore } from 'zustand';
import { fontWeights } from '../design-kit/index.ts';
import { roleName } from '../run/advisor.ts';
import { useRunDisplay } from '../run/display.tsx';
import type { RunSessionStore } from '../run/session.ts';

type Resource = EffectiveHarnessSnapshot['resources'][number];

/** Committed references and hashes only; previews never stand in for what actually ran. */
export function HarnessDetails({
  session,
  skillLabel,
}: {
  session: RunSessionStore;
  skillLabel?: ((ref: RoleSkillRef) => string | null) | undefined;
}) {
  const t = useTranslations('Harness');
  const advisorWord = useTranslations('Advice')('advisor');
  const events = useRunDisplay(session, (s) => s.events);
  const definition = useStore(session, (s) => s.definition);
  const harnesses = events.find((event) => event.type === 'run.started')?.payload.harnesses;
  const requests = events.filter((event) => event.type === 'model.request_recorded');
  const payloads = new Map(
    events
      .filter((event) => event.type === 'model.payload_recorded')
      .map((event) => [event.payload.modelCallId, event.payload]),
  );
  const tools = new Map(
    events
      .filter((event) => event.type === 'tool.requested')
      .map((event) => [event.payload.toolCallId, event.payload.name]),
  );
  const native = events
    .filter((event) => event.type === 'tool.started')
    .filter((event) => event.payload.management === 'unmanaged_native');
  const loads = events.filter(
    (event) =>
      event.type === 'harness.loaded' ||
      event.type === 'harness.tools_updated' ||
      event.type === 'harness.load_failed',
  );
  const uiHistory = events.filter((event) => event.type.startsWith('extension.ui_'));
  if (!harnesses && !requests.length && !uiHistory.length) return null;
  const resourceRow = (resource: Resource, index: number) => {
    const key = `${resource.hash}:${resource.entry ?? index}`;
    const evidence = (
      <>
        <p className="text-caption">
          {resource.name} · {resource.version}
        </p>
        {resource.skillName ? (
          <p className="text-caption text-muted-foreground">{resource.skillName}</p>
        ) : null}
        <code className="break-all text-2xs">{resource.hash}</code>
      </>
    );
    if (resource.kind !== 'skill') return <div key={key}>{evidence}</div>;
    const name = resource.entry
      ? skillLabel?.({ resourceHash: resource.hash, entry: resource.entry })
      : null;
    return (
      <details key={key}>
        <summary className="cursor-pointer break-words text-caption">
          {name ?? resource.skillName ?? resource.name}
          {resource.skillMode ? ` · ${t(resource.skillMode)}` : ''}
        </summary>
        {evidence}
      </details>
    );
  };
  // Skills nothing bound are one fold per role, so the rows above stay the role's own.
  const library = (resources: Resource[]) => {
    const others = resources.filter((resource) => resource.library);
    if (!others.length) return null;
    return (
      <details>
        <summary className="cursor-pointer text-caption">
          {t('librarySkills', { count: others.length })}
        </summary>
        <div className="mt-1 flex flex-col gap-1 pl-3">{others.map(resourceRow)}</div>
      </details>
    );
  };
  return (
    <details className="mb-4 rounded-lg fill-group p-3" data-testid="harness-details">
      <summary
        className="cursor-pointer text-subtitle"
        style={{ fontVariationSettings: fontWeights.semibold }}
      >
        {t('applied')}
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        {uiHistory.length ? (
          <details>
            <summary className="cursor-pointer text-caption">{t('uiHistory')}</summary>
            <ul className="text-2xs">
              {uiHistory.map((event) => (
                <li key={event.eventId}>
                  {event.executionId} ·{' '}
                  {'requestId' in event.payload ? event.payload.requestId : ''} · {event.type}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {Object.entries(harnesses ?? {}).map(([roleId, snapshot]) => (
          <section key={roleId} className="flex flex-col gap-1 border-b border-border pb-3">
            <h3 className="text-subtitle" style={{ fontVariationSettings: fontWeights.semibold }}>
              {roleName(definition, roleId, advisorWord)} · {snapshot.binding.profileId} · r
              {snapshot.binding.revision}
            </h3>
            <p className="text-caption">{t(snapshot.policy)}</p>
            {snapshot.layers?.length ? (
              <dl className="text-caption">
                <dt style={{ fontVariationSettings: fontWeights.semibold }}>{t('layers')}</dt>
                {snapshot.layers.map((layer) => (
                  <dd key={layer.scope}>
                    {t(layer.scope)} · {layer.binding.profileId} · r{layer.binding.revision}
                  </dd>
                ))}
              </dl>
            ) : null}
            {snapshot.projectTools?.mcpServerIds?.length ? (
              <p className="break-words text-caption text-muted-foreground">
                {t('appliedMcp', { ids: snapshot.projectTools.mcpServerIds.join(', ') })}
              </p>
            ) : null}
            <p className="break-words text-caption text-muted-foreground">
              {t('allowedTools')}: {snapshot.allowedTools.join(', ') || t('noTools')}
            </p>
            {snapshot.policy === 'trusted-native' ? (
              <p className="text-caption text-warning">{t('nativeWarning')}</p>
            ) : null}
            {snapshot.resources.filter((resource) => !resource.library).map(resourceRow)}
            {library(snapshot.resources)}
            <p className="break-all font-mono text-2xs text-muted-foreground">
              {snapshot.snapshotHash}
            </p>
          </section>
        ))}
        {loads.map((event) => (
          <details key={event.eventId}>
            <summary className="cursor-pointer text-caption">
              {event.executionId} ·{' '}
              {event.type === 'harness.loaded'
                ? t('loaded')
                : event.type === 'harness.tools_updated'
                  ? t('toolsUpdated', { revision: event.payload.revision })
                  : t('loadFailed')}
            </summary>
            {event.type !== 'harness.load_failed' ? (
              <ul className="text-caption">
                {event.payload.tools.map((tool) => (
                  <li key={tool.name}>
                    {tool.name} · {tool.source} · {tool.sideEffect}
                  </li>
                ))}
                {(event.type === 'harness.loaded' ? (event.payload.commands ?? []) : []).map(
                  (command) => (
                    <li key={command.alias}>
                      /{command.alias} · {command.source} · {t('startupOnly')}
                    </li>
                  ),
                )}
              </ul>
            ) : (
              <p className="text-caption text-danger">{event.payload.code}</p>
            )}
          </details>
        ))}
        <h3 className="text-caption" style={{ fontVariationSettings: fontWeights.semibold }}>
          {t('requests', { count: requests.length })}
        </h3>
        <div className="max-h-80 overflow-auto">
          {requests.slice(-200).map((event) => {
            const request = event.payload;
            const payload = payloads.get(request.modelCallId);
            return (
              <details key={event.eventId} className="border-b border-border py-2">
                <summary className="cursor-pointer text-caption">
                  {request.modelCallId} · {request.purpose} · {request.contextBytes} B
                </summary>
                <div className="flex flex-col gap-1 p-2 text-2xs">
                  <p>{event.executionId}</p>
                  <p>{t('contextHash')}</p>
                  <code className="break-all">{request.contextHash}</code>
                  {request.sections.map((section) => (
                    <p key={`${section.name}:${section.hash}`}>
                      {section.name} · {section.source} · {section.bytes} B ·{' '}
                      <code className="break-all">{section.hash}</code>
                    </p>
                  ))}
                  {payload ? (
                    <>
                      <p>
                        {t('payloadHash')} · {payload.payloadBytes} B
                      </p>
                      <code className="break-all">{payload.payloadHash}</code>
                      <p>
                        {t('skillDelivery')}:{' '}
                        {payload.skills
                          ? payload.skills.map((skill) => skill.name).join(', ') ||
                            t('noSkillsDelivered')
                          : t('skillDeliveryUnknown')}
                      </p>
                    </>
                  ) : (
                    <p>{t('payloadAbsent')}</p>
                  )}
                </div>
              </details>
            );
          })}
        </div>
        {native.map((event) => (
          <p key={event.eventId} className="text-caption text-warning">
            {tools.get(event.payload.toolCallId) ?? event.payload.toolCallId} · {t('unmanaged')} ·{' '}
            {event.payload.executionId}
          </p>
        ))}
      </div>
    </details>
  );
}

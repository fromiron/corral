import { createHash } from 'node:crypto';
import { Identifier, type ProviderPayloadRecord } from '@corral/contracts';
import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { type inspectContext, reconcileContextUsage } from './context-usage.ts';
import { pruneToolResults } from './ported/dsh/context.ts';

type ProjectedOutput = NonNullable<ProviderPayloadRecord['toolOutputs']>[number];
type Accounting = Pick<ProviderPayloadRecord, 'contextUsage' | 'toolOutputs' | 'inputChanges'>;
type Parts = Map<string, number>;
type Input = { modelCallId: string; messages: Parts; schemas: Parts; skills: Parts };

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function added(current: Parts, previous: Parts) {
  let tokens = 0;
  for (const [key, count] of current) tokens += Math.max(0, count - (previous.get(key) ?? 0));
  return tokens;
}

export class PayloadAccounting {
  private previous: Input | undefined;
  private readonly projections = new Map<string, ProjectedOutput>();

  prune<T extends { messages: AgentMessage[] }>(context: T): T {
    return pruneToolResults(context, (toolCallId, kind, before, after) => {
      if (before === after || !Identifier.safeParse(toolCallId).success) return;
      this.projections.set(digest(after), {
        toolCallId,
        kind,
        originalBytes: Buffer.byteLength(before),
        projectedBytes: Buffer.byteLength(after),
      });
    });
  }

  record(
    modelCallId: string,
    measured: ReturnType<typeof inspectContext>,
    serialized: string,
    turn: boolean,
  ): Accounting {
    const input: Input = {
      modelCallId,
      messages: new Map(),
      schemas: new Map(),
      skills: new Map(),
    };
    const present = new Map<string, ProjectedOutput>();
    for (const probe of measured.probes) {
      if (!probe.sourceToolCallId) continue;
      const projection = this.projections.get(digest(probe.text));
      if (projection?.toolCallId === probe.sourceToolCallId) present.set(probe.text, projection);
    }
    const outputs = new Set<ProjectedOutput>();
    const contextUsage = reconcileContextUsage(measured.usage, measured.probes, serialized, {
      part(category, value, tokens) {
        if (!turn) return;
        const parts =
          category === 'messages'
            ? input.messages
            : category === 'skills'
              ? input.skills
              : category === 'system_tools' || category === 'mcp_tools'
                ? input.schemas
                : null;
        if (!parts) return;
        const key = digest(value);
        parts.set(key, (parts.get(key) ?? 0) + tokens);
      },
      toolResult(value) {
        const projection = present.get(value);
        if (projection) outputs.add(projection);
      },
    });
    const record: Accounting = { contextUsage };
    if (outputs.size && contextUsage.completeness !== 'error') record.toolOutputs = [...outputs];
    if (!turn) return record;
    const previous = this.previous;
    this.previous = contextUsage.completeness === 'complete' ? input : undefined;
    if (this.previous && previous) {
      record.inputChanges = {
        previousModelCallId: previous.modelCallId,
        addedMessageTokens: added(input.messages, previous.messages),
        removedMessageTokens: added(previous.messages, input.messages),
        ...(added(input.schemas, previous.schemas) || added(previous.schemas, input.schemas)
          ? { toolSchemasChanged: true }
          : {}),
        ...(added(input.skills, previous.skills) || added(previous.skills, input.skills)
          ? { skillsChanged: true }
          : {}),
      };
    }
    return record;
  }
}

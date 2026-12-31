import {
  ExternalToolKind,
  type ProofBriefView,
  PublicProofBriefView,
  RunEvent,
  type VisualCompareBlock,
} from '@corral/contracts';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';

interface Field {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  format?: string;
  pattern?: string;
  properties?: Record<string, Field>;
  propertyNames?: Field;
  additionalProperties?: Field | boolean;
  required?: string[];
  items?: Field;
  prefixItems?: Field[];
  minItems?: number;
  maxItems?: number;
  anyOf?: Field[];
  oneOf?: Field[];
}
const schemas = new Map<string, Field>();
const digestPatterns = new Set([
  '^[a-f0-9]{64}$',
  '^[0-9a-f]{64}$',
  '^[a-f0-9]{40,64}$',
  '^(?:[a-f0-9]{40}|[a-f0-9]{64})$',
]);
function matches(schema: Field, value: unknown): boolean {
  if ('const' in schema) return value === schema.const;
  if (schema.enum) return schema.enum.includes(value);
  if (schema.type === 'object')
    return (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      (schema.required ?? []).every((key) => Object.hasOwn(value, key)) &&
      Object.entries(schema.properties ?? {}).every(([key, field]) => {
        if (!Object.hasOwn(value, key)) return true;
        const actual = Reflect.get(value, key);
        return (
          (!('const' in field) || actual === field.const) &&
          (!field.enum || field.enum.includes(actual))
        );
      })
    );
  if (schema.type === 'array')
    return (
      Array.isArray(value) &&
      value.length >= (schema.minItems ?? 0) &&
      value.length <= (schema.maxItems ?? Infinity) &&
      (schema.prefixItems ?? []).every(
        (item, index) => index >= value.length || matches(item, value[index]),
      )
    );
  if (schema.type === 'null') return value === null;
  return typeof value === (schema.type === 'integer' ? 'number' : schema.type);
}

const alias = (text: string) => `ref_${bytesToHex(sha256(utf8ToBytes(text))).slice(0, 24)}`;
function clean(schema: Field, value: unknown): unknown {
  if ('const' in schema) return schema.const;
  if (schema.enum) return schema.enum.includes(value) ? value : null;
  const union = schema.oneOf ?? schema.anyOf;
  if (union) {
    const shape = union.find((field) => matches(field, value));
    if (!shape) throw new Error('Unsupported public event shape');
    return clean(shape, value);
  }
  if (schema.type === 'object' && value && typeof value === 'object') {
    if (!schema.properties) {
      if (
        typeof schema.additionalProperties !== 'object' ||
        !schema.additionalProperties.type ||
        !schema.propertyNames
      )
        return {};
      const fields = schema.additionalProperties;
      return Object.fromEntries(
        Object.entries(value).map(([key, v]) => [
          schema.propertyNames?.enum?.includes(key) ? key : alias(key),
          clean(fields, v),
        ]),
      );
    }
    return Object.fromEntries(
      Object.entries(schema.properties)
        .filter(([key]) => Object.hasOwn(value, key))
        .map(([key, field]) => {
          const input = Reflect.get(value, key);
          if (key === 'envSlots' && Array.isArray(input))
            return [key, input.map((_, index) => `ENV_${index + 1}`)];
          return [key, clean(field, input)];
        }),
    );
  }
  if (schema.type === 'array' && Array.isArray(value))
    return value.map((v, i) => clean(schema.prefixItems?.[i] ?? schema.items ?? {}, v));
  if (schema.type === 'string' && typeof value === 'string') {
    if (schema.format === 'date-time') return new Date(value).toISOString();
    if (schema.pattern && digestPatterns.has(schema.pattern)) return value;
    if (schema.pattern?.startsWith('^extension:')) return 'extension:redacted@1';
    if (schema.pattern?.startsWith('^http:')) return 'http://127.0.0.2:1/redacted';
    if (schema.pattern?.startsWith('^https?:')) return 'http://127.0.0.2:1';
    if (schema.pattern?.startsWith('^\\/[')) return '/redacted';
    return schema.pattern ? alias(value) : 'redacted';
  }
  if (typeof value === 'number') {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (types.includes('number') || types.includes('integer')) return value;
  }
  if (schema.type === 'boolean' && typeof value === 'boolean') return value;
  return null;
}
export function shareableVisuals(
  block: VisualCompareBlock,
  runHeads?: ReadonlySet<string>,
): VisualCompareBlock {
  const pairs = block.private
    ? []
    : block.pairs.filter(
        (pair) =>
          !pair.private &&
          !pair.reusedFrom &&
          (!runHeads || !pair.capturedRunNumber || runHeads.has(pair.head.captureId)),
      );
  const sharedPairs = pairs.some((pair) => pair.screen || pair.route)
    ? pairs.map(({ screen, route, ...pair }) => pair)
    : pairs;
  const statuses = block.private ? [] : block.scenarioStatuses?.filter((item) => !item.private);
  if (
    !block.private &&
    pairs.length === block.pairs.length &&
    statuses?.length === block.scenarioStatuses?.length
  )
    return sharedPairs === pairs ? block : { ...block, pairs: sharedPairs };
  return {
    kind: 'visual_compare',
    pairs: sharedPairs,
    ...(statuses?.length ? { scenarioStatuses: statuses } : {}),
    provenance: statuses?.find((item) => item.provenance.kind !== 'observed')?.provenance ??
      pairs[0]?.provenance ??
      statuses?.[0]?.provenance ?? { kind: 'unavailable', reason: 'not_run' },
  };
}
export function publicProof(view: ProofBriefView, runHeads?: ReadonlySet<string>) {
  const schema = z.toJSONSchema(PublicProofBriefView, { io: 'input' }) as Field;
  const visualCompare = shareableVisuals(view.visualCompare, runHeads);
  const removedEvidence =
    view.visualCompare.private ||
    visualCompare.pairs.length !== view.visualCompare.pairs.length ||
    (visualCompare.scenarioStatuses?.length ?? 0) !==
      (view.visualCompare.scenarioStatuses?.length ?? 0);
  const owner = view.overallProvenance;
  const overallProvenance =
    removedEvidence &&
    (((owner.kind === 'observed' || owner.kind === 'stale') && owner.sourceKind === 'capture') ||
      (owner.kind === 'unavailable' && owner.reason.startsWith('auth_')))
      ? visualCompare.provenance
      : owner;
  return PublicProofBriefView.parse(clean(schema, { ...view, overallProvenance, visualCompare }));
}
export function scrubRunEvents(events: RunEvent[]) {
  return events.map((event) => {
    let schema = schemas.get(event.type);
    if (!schema) {
      const shape = RunEvent.options.find((option) => option.shape.type.value === event.type);
      if (!shape) throw new Error('Unsupported public event type');
      schema = z.toJSONSchema(shape, { io: 'input' }) as Field;
      schemas.set(event.type, schema);
    }
    const scrubbed = RunEvent.parse(clean(schema, event));
    if (event.type !== 'tool.requested' || scrubbed.type !== 'tool.requested') return scrubbed;
    const kind = ExternalToolKind.safeParse(event.payload.validatedArgs.kind);
    if (!kind.success || event.payload.name !== `external_${kind.data}`) return scrubbed;
    return {
      ...scrubbed,
      payload: {
        ...scrubbed.payload,
        name: event.payload.name,
        validatedArgs: { kind: kind.data },
      },
    };
  });
}

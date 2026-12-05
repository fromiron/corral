import { createHash } from 'node:crypto';
import type { MetricCompareBlock, ProofProvenance, VerificationReport } from '@corral/contracts';
import { z } from 'zod';
import { MAX_EXTRA_BLOCKS, proofLabel } from './extra-block.ts';
import { fencedJson, parseJson } from './fences.ts';

const Metric = z
  .strictObject({
    label: z.string().min(1).max(80),
    unit: z.string().max(24).default(''),
    value: z.number().optional(),
    before: z.number().optional(),
    after: z.number().optional(),
    higherIsBetter: z.boolean().optional(),
  })
  .refine((m) => (m.value !== undefined) !== (m.before !== undefined || m.after !== undefined));
const Payload = z.strictObject({ corralMetrics: z.array(Metric).min(1).max(64) });
type Measurement = z.infer<typeof Metric>;
export function reportMetrics(report: VerificationReport) {
  if (
    !report.endedAt ||
    report.state !== 'completed' ||
    !report.cleanupConfirmed ||
    !report.targetUnchanged ||
    report.output.truncated ||
    !report.output.text.includes('corralMetrics')
  )
    return [];
  const text = report.output.text;
  for (const input of [parseJson(text), ...fencedJson(text, ['json', 'corral-metrics'])]) {
    const result = Payload.safeParse(input);
    if (!result.success) continue;
    const metrics = result.data.corralMetrics;
    if (metrics.some((m) => proofLabel(m.label) !== m.label || proofLabel(m.unit) !== m.unit))
      continue;
    if (new Set(metrics.map((m) => m.label)).size === metrics.length) return metrics;
  }
  return [];
}

type Sample = { report: VerificationReport; name: string; measurements: Measurement[] };
type Observed = Extract<ProofProvenance, { kind: 'observed' }>;
export function metricRecords(
  baseTree: string,
  headTree: string,
  registered: { id: string }[],
  reports: Sample[],
) {
  const records = new Map<string, { block: MetricCompareBlock; source: Observed }>();
  const samples = reports.filter((r) => r.measurements.length);
  for (const { id } of registered) {
    const matches = samples.filter((s) => s.report.commandId === id);
    const base = matches.find((s) => s.report.tree === baseTree);
    const measured =
      matches.find((s) => s.report.tree === headTree) ??
      matches.find((s) => s.report.tree !== baseTree) ??
      base;
    if (!measured?.report.endedAt) continue;
    const { report } = measured;
    const baseOnly = measured === base && baseTree !== headTree;
    const metrics: MetricCompareBlock['metrics'] = [];
    const baseline = new Map(
      base?.measurements.filter((m) => m.value !== undefined).map((m) => [m.label, m]),
    );
    for (const m of measured.measurements) {
      const prior = baseline.get(m.label);
      const paired = prior?.unit === m.unit;
      if (paired) baseline.delete(m.label);
      if (m.value === undefined) {
        metrics.push({
          name: m.label,
          unit: m.unit,
          base: m.before ?? null,
          head: m.after ?? null,
        });
      } else {
        metrics.push({
          name: m.label,
          unit: m.unit,
          base: paired ? (prior.value ?? null) : null,
          head: baseOnly ? null : m.value,
        });
      }
    }
    for (const m of baseline.values()) {
      metrics.push({ name: m.label, unit: m.unit, base: m.value ?? null, head: null });
    }
    const sourceId =
      base && base !== measured
        ? 'metric_' +
          createHash('sha256')
            .update(JSON.stringify([base.report.verificationId, report.verificationId]))
            .digest('hex')
        : report.verificationId;
    const source: Observed = {
      kind: 'observed',
      sourceKind: 'verification_report',
      sourceId,
      tree: report.tree,
      recordedAt: measured.report.endedAt,
    };
    records.set(sourceId, {
      block: {
        kind: 'metric_compare',
        title: proofLabel(measured.name),
        metrics,
        provenance: source,
      },
      source,
    });
    if (records.size === MAX_EXTRA_BLOCKS) break;
  }
  return records;
}

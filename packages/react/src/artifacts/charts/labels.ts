import type { DiagramDiffBlock, ProofProvenance } from '@corral/contracts';
import type { ProvenanceLabels } from '../../components/Provenance.tsx';

export type UnavailableReason = Extract<ProofProvenance, { kind: 'unavailable' }>['reason'];
export type NodeChange = DiagramDiffBlock['nodes'][number]['change'];

export const defaultFlowLabels = {
  flow: 'Flow',
  architecture: 'Architecture',
  before: 'Before',
  compare: 'Compare',
  after: 'After',
  added: 'Added',
  removed: 'Removed',
  changed: 'Changed',
  unchanged: 'Unchanged',
  impact: 'Impact',
  unspecified: 'Previous label unavailable',
  emptySide: 'No stages in this version.',
  beforeOnly: 'Before only',
  afterOnly: 'After only',
  focus: 'Focus on changes',
  fold: (count: number) => `${count} unchanged ${count === 1 ? 'stage' : 'stages'}`,
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  resetZoom: 'Reset zoom',
  unlinked: 'No verified links to changed lines.',
  checkInBrief: 'Open the Brief to check which lines match this diagram.',
};
export type FlowLabels = typeof defaultFlowLabels;

export interface VisualBlockLabels extends ProvenanceLabels {
  unavailable: string;
  unavailableReasons: Record<UnavailableReason, string>;
  viewAsTable: string;
  viewAsChart: string;
  noValues: string;
  item: string;
  moreSeries: (count: number) => string;
  chartSummary: (title: string, series: number, items: number) => string;
  metric: string;
  base: string;
  head: string;
  change: string;
  notMeasured: string;
  notCompared: string;
  noChange: string;
  metricSummary: (title: string, metrics: number) => string;
  showMore: (count: number) => string;
  filesInDiagram: string;
  openFile: (path: string) => string;
  diagramFailed: string;
  diagramSummary: (title: string, changes: Record<NodeChange, number>) => string;
  flow?: FlowLabels;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export const defaultVisualBlockLabels: VisualBlockLabels = {
  observed: (sha) => `Observed · ${sha}`,
  stale: 'Stale',
  staleDetail: (recorded, current) => `Recorded on ${recorded}; the target is now ${current}`,
  agentSummary: 'Agent summary',
  agentDetail: 'Written by an agent, not observed',
  unavailable: 'Comparison unavailable',
  unavailableReasons: {
    scenario_not_configured: 'No scenario is set up',
    browser_unavailable: 'No browser was available',
    build_failed: 'The build failed',
    readiness_failed: 'The page never became ready',
    auth_failed: 'Sign-in did not hold',
    auth_unavailable: 'The test sign-in is unavailable',
    fixture_mismatch: 'The fixtures did not match',
    cleanup_unconfirmed: 'Cleanup could not be confirmed',
    source_drift: 'The source changed during the comparison',
    not_run: 'Not run',
  },
  viewAsTable: 'View as table',
  viewAsChart: 'View as chart',
  noValues: 'No values to show.',
  item: 'Item',
  moreSeries: (count) => `${count} more series in the table`,
  chartSummary: (title, series, items) =>
    `${title}: ${series} series over ${plural(items, 'item', 'items')}`,
  metric: 'Metric',
  base: 'Base',
  head: 'Head',
  change: 'Change',
  notMeasured: 'Not measured',
  notCompared: 'Not compared',
  noChange: 'No change',
  metricSummary: (title, metrics) =>
    `${title}: base and head for ${plural(metrics, 'metric', 'metrics')}`,
  showMore: (count) => `Show ${count} more`,
  filesInDiagram: 'Files in this diagram',
  openFile: (path) => `Open ${path}`,
  diagramFailed: 'This diagram could not be drawn.',
  diagramSummary: (title, changes) => {
    const parts = (['added', 'changed', 'removed', 'unchanged'] as const)
      .filter((change) => changes[change] > 0)
      .map((change) => `${changes[change]} ${change}`);
    return parts.length ? `${title}: ${parts.join(', ')}` : title;
  },
};

export const visualBlockLabels = (labels?: Partial<VisualBlockLabels>): VisualBlockLabels =>
  labels ? { ...defaultVisualBlockLabels, ...labels } : defaultVisualBlockLabels;

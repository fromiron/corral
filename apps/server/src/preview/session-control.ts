import type {
  PreviewControlInterruption,
  PreviewControlObservation,
  PreviewControlRequest,
  PreviewControlState,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';

const messages: Record<PreviewControlInterruption, string> = {
  humanControl:
    'A person controls the preview or a handoff is in progress. Wait for control to return, then request browser_snapshot.',
  epochMismatch:
    'Preview control changed. Request browser_snapshot and use its epoch and snapshotRef.',
  viewerMismatch: 'This viewer does not control the preview.',
  closed: 'The managed preview has ended.',
};

export class BrowserControlInterrupted extends ToolRefusal {
  readonly reason: PreviewControlInterruption;

  constructor(reason: PreviewControlInterruption) {
    super(reason === 'closed' ? 'TARGET_TERMINAL' : 'REVISION_CONFLICT', messages[reason]);
    this.name = 'BrowserControlInterrupted';
    this.reason = reason;
  }
}

type Binding = { expectedEpoch?: number; snapshotRef?: string; snapshot?: boolean };
type AfterDrain = () => Promise<string | null>;
type ControlPorts = {
  update?: (state: PreviewControlState, viewerId: string | null) => Promise<void>;
  observe?: (observation: PreviewControlObservation) => void;
  now?: () => string;
};

export class SessionControl {
  private readonly leaseId: string;
  private readonly ports: ControlPorts;
  private phase: PreviewControlState['phase'] = 'agent';
  private epoch = 0;
  private viewer: string | null = null;
  private snapshotRef: string | null = null;
  private taken = false;
  private tail = Promise.resolve();

  constructor(leaseId: string, ports: ControlPorts = {}) {
    this.leaseId = leaseId;
    this.ports = ports;
  }

  get state(): PreviewControlState {
    return {
      leaseId: this.leaseId,
      phase: this.phase,
      epoch: this.epoch,
      snapshotRef: this.snapshotRef,
    };
  }

  connect(viewerId: string) {
    this.assertOpen();
    if (this.viewer && this.viewer !== viewerId)
      throw new BrowserControlInterrupted('viewerMismatch');
    this.viewer = viewerId;
    return this.state;
  }

  status(viewerId: string) {
    if (this.phase !== 'closed') this.assertViewer(viewerId);
    return this.state;
  }

  async agent<T>(run: (epoch: number) => Promise<T>, binding: Binding = {}): Promise<T> {
    this.assertOpen();
    if (this.phase !== 'agent') throw new BrowserControlInterrupted('humanControl');
    const epoch = this.epoch;
    return this.enqueue(async () => {
      this.assertOpen();
      if (epoch !== this.epoch) throw new BrowserControlInterrupted('epochMismatch');
      if (
        (binding.expectedEpoch !== undefined && binding.expectedEpoch !== epoch) ||
        (!binding.snapshot &&
          epoch > 0 &&
          (binding.expectedEpoch !== epoch ||
            !this.snapshotRef ||
            binding.snapshotRef !== this.snapshotRef))
      )
        throw new BrowserControlInterrupted('epochMismatch');
      try {
        return await run(epoch);
      } finally {
        this.assertOpen();
      }
    });
  }

  snapshot(epoch: number, ref: string) {
    if (this.phase === 'agent' && this.epoch === epoch) this.snapshotRef = ref;
  }

  async take(request: PreviewControlRequest) {
    this.assertRequest(request);
    if (this.phase === 'human') return this.state;
    if (this.phase !== 'agent') throw new BrowserControlInterrupted('humanControl');
    this.advance('taking');
    const epoch = this.epoch;
    const updating = this.update().then(
      () => true,
      () => false,
    );
    return this.enqueue(async () => {
      if (!(await updating)) throw new BrowserControlInterrupted('closed');
      this.assertRequest({ viewerId: request.viewerId, expectedEpoch: epoch });
      this.phase = 'human';
      await this.update();
      this.assertRequest({ viewerId: request.viewerId, expectedEpoch: epoch });
      this.taken = true;
      this.ports.observe?.({
        type: 'preview.control_taken',
        payload: { leaseId: this.leaseId, epoch, at: this.now() },
      });
      return this.state;
    });
  }

  async release(request: PreviewControlRequest, afterDrain: AfterDrain) {
    this.assertRequest(request);
    if (this.phase !== 'human') throw new BrowserControlInterrupted('viewerMismatch');
    return this.returnToAgent('returned', afterDrain);
  }

  async disconnect(viewerId: string, afterDrain: AfterDrain) {
    if (this.viewer !== viewerId || this.phase === 'closed') return;
    this.viewer = null;
    if (this.phase === 'taking' || this.phase === 'human')
      await this.returnToAgent('disconnected', afterDrain);
  }

  close() {
    if (this.phase === 'closed') return;
    this.advance('closed');
    this.viewer = null;
    this.recordRelease('revoked');
  }

  private async returnToAgent(reason: 'returned' | 'disconnected', afterDrain: AfterDrain) {
    this.advance('releasing');
    const epoch = this.epoch;
    const draining = this.update().then(
      () => true,
      () => false,
    );
    return this.enqueue(async () => {
      if (!(await draining)) throw new BrowserControlInterrupted('closed');
      this.assertOpen();
      const ref = await afterDrain().catch(() => null);
      this.assertOpen();
      if (this.epoch !== epoch) throw new BrowserControlInterrupted('epochMismatch');
      this.snapshotRef = ref;
      this.phase = 'agent';
      this.recordRelease(reason);
      await this.update();
      return this.state;
    });
  }

  private recordRelease(reason: 'returned' | 'disconnected' | 'revoked') {
    if (!this.taken) return;
    this.taken = false;
    this.ports.observe?.({
      type: 'preview.control_released',
      payload: {
        leaseId: this.leaseId,
        epoch: this.epoch,
        at: this.now(),
        reason,
        snapshotRef: this.snapshotRef,
      },
    });
  }

  private now() {
    return this.ports.now?.() ?? new Date().toISOString();
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const result = this.tail.then(run);
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private advance(phase: PreviewControlState['phase']) {
    this.phase = phase;
    this.epoch++;
    this.snapshotRef = null;
  }

  private async update() {
    try {
      await this.ports.update?.(this.state, this.viewer);
    } catch {
      this.close();
      throw new BrowserControlInterrupted('closed');
    }
  }

  private assertOpen() {
    if (this.phase === 'closed') throw new BrowserControlInterrupted('closed');
  }

  private assertViewer(viewerId: string) {
    if (this.viewer !== viewerId) throw new BrowserControlInterrupted('viewerMismatch');
  }

  private assertRequest(request: PreviewControlRequest) {
    this.assertOpen();
    if (request.expectedEpoch !== this.epoch) throw new BrowserControlInterrupted('epochMismatch');
    this.assertViewer(request.viewerId);
  }
}

import { Gate } from '@corral/testkit';
import { expect, it } from 'vitest';
import { BrowserControlInterrupted, SessionControl } from '../src/preview/session-control.ts';

it('drains the active action, refuses prior queued actions, and gates resumption on the snapshot', async () => {
  const entered = new Gate();
  const finish = new Gate();
  const snapshotStarted = new Gate();
  const finishSnapshot = new Gate();
  const controller = new SessionControl('preview_shared');
  controller.connect('viewer_one');
  const active = controller.agent(async () => {
    entered.open();
    await finish.wait();
  });
  await entered.wait();
  const queued = controller.agent(async () => {
    throw new Error('stale action reached the browser');
  });
  const stale = expect(queued).rejects.toMatchObject({
    name: 'BrowserControlInterrupted',
    reason: 'epochMismatch',
  });
  const taken = controller.take({ viewerId: 'viewer_one', expectedEpoch: 0 });
  expect(controller.state).toMatchObject({ phase: 'taking', epoch: 1 });
  await expect(controller.agent(async () => {})).rejects.toMatchObject({
    reason: 'humanControl',
  });
  finish.open();
  await Promise.all([active, stale, taken]);
  expect(controller.state).toMatchObject({ phase: 'human', epoch: 1 });

  const returning = controller.release({ viewerId: 'viewer_one', expectedEpoch: 1 }, async () => {
    snapshotStarted.open();
    await finishSnapshot.wait();
    return 'snapshot_after_edit';
  });
  await snapshotStarted.wait();
  expect(controller.state).toMatchObject({ phase: 'releasing', epoch: 2, snapshotRef: null });
  await expect(controller.agent(async () => {})).rejects.toBeInstanceOf(BrowserControlInterrupted);
  finishSnapshot.open();
  await returning;
  expect(controller.state).toMatchObject({
    phase: 'agent',
    epoch: 2,
    snapshotRef: 'snapshot_after_edit',
  });
  await expect(
    controller.agent(async () => {}, { expectedEpoch: 2, snapshotRef: 'snapshot_before_edit' }),
  ).rejects.toMatchObject({ reason: 'epochMismatch' });
  await expect(
    controller.agent(async () => 'resumed', {
      expectedEpoch: 2,
      snapshotRef: 'snapshot_after_edit',
    }),
  ).resolves.toBe('resumed');
});

it('releases only the connected viewer, then rejects both sides immediately on revocation', async () => {
  const controller = new SessionControl('preview_shared');
  controller.connect('viewer_one');
  await expect(controller.take({ viewerId: 'viewer_two', expectedEpoch: 0 })).rejects.toMatchObject(
    { reason: 'viewerMismatch' },
  );
  await controller.take({ viewerId: 'viewer_one', expectedEpoch: 0 });
  await controller.disconnect('viewer_one', async () => 'snapshot_disconnected');
  expect(controller.state).toMatchObject({
    phase: 'agent',
    epoch: 2,
    snapshotRef: 'snapshot_disconnected',
  });
  controller.connect('viewer_new');
  await controller.take({ viewerId: 'viewer_new', expectedEpoch: 2 });
  controller.close();
  expect(controller.state).toMatchObject({ phase: 'closed', epoch: 4, snapshotRef: null });
  await expect(controller.agent(async () => {})).rejects.toMatchObject({ reason: 'closed' });
  await expect(
    controller.release({ viewerId: 'viewer_new', expectedEpoch: 3 }, async () => {
      throw new Error('revoked preview should not take a snapshot');
    }),
  ).rejects.toMatchObject({ reason: 'closed' });
});

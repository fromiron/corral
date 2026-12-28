import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import {
  canonicalJson,
  type RegisteredCheck,
  SnapshotVerificationView,
  type StartSnapshotVerification,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';

const snapshotOwner = "json_extract(report_json,'$.owner.kind')='direct_snapshot'";

export function snapshotRecords(
  db: Db,
  sessionId: string,
  checks: RegisteredCheck[],
): SnapshotVerificationView[] {
  return db
    .prepare<[string], { command_json: string; report_json: string }>(`
      SELECT command_json,report_json FROM verifications
      WHERE session_id=? AND ${snapshotOwner}
      ORDER BY started_at DESC, rowid DESC LIMIT 50`)
    .all(sessionId)
    .map((row) => {
      const report = SnapshotVerificationView.shape.report.parse(JSON.parse(row.report_json));
      const command = JSON.parse(row.command_json) as RegisteredCheck;
      const current = checks.find((check) => check.id === report.commandId);
      return {
        verificationId: report.verificationId,
        commandId: report.commandId,
        name: command.name,
        argv: command.argv,
        tree: report.tree,
        capturedAt: report.owner.capturedAt,
        report,
        output: report.output.text,
        configChanged: !current || canonicalJson(command) !== canonicalJson(current),
      };
    });
}

export function snapshotOperation(db: Db, sessionId: string, request: StartSnapshotVerification) {
  const existing = db
    .prepare<
      [string, string],
      { id: string; command_id: string; binding: string; identity: string; revision: number }
    >(`
      SELECT id,command_id,json_extract(report_json,'$.owner.bindingId') binding,
        json_extract(report_json,'$.owner.identity') identity,json_extract(report_json,'$.configRevision') revision
      FROM verifications WHERE session_id=? AND ${snapshotOwner} AND json_extract(report_json,'$.owner.operationId')=?`)
    .get(sessionId, request.operationId);
  if (
    existing &&
    existing.command_id === request.commandId &&
    existing.binding === request.expectedBindingId &&
    existing.identity === request.expectedIdentity &&
    existing.revision === request.expectedChecksRevision
  )
    return existing.id;
  if (
    existing ||
    db
      .prepare('SELECT 1 FROM registered_launch_records WHERE session_id=? AND operation_id=?')
      .get(sessionId, request.operationId)
  )
    throw new ToolRefusal(
      'IDEMPOTENCY_CONFLICT',
      'This operation ID was already used for a different check request.',
    );
  return null;
}

export function requireOutsideFolder(root: string, candidate: string) {
  const path = relative(root, candidate);
  if (!isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep))
    throw new ToolRefusal(
      'CAPABILITY_DENIED',
      'Verification storage and executables must be outside the linked folder.',
    );
}

export async function privateSnapshot(root: string) {
  const parent = await realpath(tmpdir());
  requireOutsideFolder(root, parent);
  const directory = await mkdtemp(join(parent, 'corral-snapshot-'));
  return {
    sourceDirectory: join(directory, 'snapshot.git'),
    copyRoot: join(directory, 'checks'),
    cleanupSnapshot: () => rm(directory, { recursive: true, force: true }),
  };
}

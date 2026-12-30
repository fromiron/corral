import {
  type Clock,
  type ProofCaptureOnceRequest,
  type ProofCaptureRequest,
  type VisualCapturePair,
  VisualCompareBlock,
  type WorkspaceTarget,
} from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import type { Db } from '@corral/storage-sqlite';
import { hashValue } from '../repo-config/content.ts';
import { unavailable } from './pair-capture.ts';

type Copy = Pick<WorkspaceTarget, 'bindingId' | 'copyGeneration'>;

export function oneOffPrefix(sessionId: string, copy: Copy) {
  return (
    'brief_once_' + hashValue([sessionId, copy.bindingId, copy.copyGeneration]).slice(0, 24) + '_'
  );
}

export function savedCaptures(
  db: Db,
  sessionId: string,
  copy: Copy | null,
  selection: 'latest' | 'all',
) {
  const prefix = copy && oneOffPrefix(sessionId, copy);
  const params = {
    sessionId,
    bindingId: copy?.bindingId ?? null,
    generation: copy?.copyGeneration ?? null,
    oneOff: prefix && `${prefix}*`,
  };
  const rows = db
    .prepare<
      typeof params,
      { scenario_id: string; scenario_revision: number; block_json: string }
    >(`
    WITH receipts AS MATERIALIZED (
      SELECT c.id AS capture,o.target_json
      FROM workbench_operations o JOIN proof_captures c ON c.id=json_extract(o.result_json,'$.capture')
      WHERE o.kind='proof.capture' AND c.session_id=@sessionId
    ), matching AS (
      SELECT c.id,c.scenario_id FROM proof_captures c LEFT JOIN receipts r ON r.capture=c.id
      WHERE c.session_id=@sessionId AND (
        (json_extract(r.target_json,'$.sessionId')=@sessionId
          AND json_extract(r.target_json,'$.bindingId')=@bindingId
          AND json_extract(r.target_json,'$.copyGeneration')=@generation)
        OR (r.capture IS NULL AND (c.scenario_id GLOB @oneOff OR (
          coalesce(@generation,1)=1 AND NOT EXISTS (
            SELECT 1 FROM session_worktrees WHERE session_id=@sessionId
              AND (copy_generation<>1 OR binding_id IS NOT @bindingId)
          )
        )))
      )
    )
    SELECT scenario_id,scenario_revision,block_json FROM proof_captures WHERE id IN (
      ${selection === 'latest' ? 'SELECT max(id) FROM matching GROUP BY scenario_id' : 'SELECT id FROM matching'}
    ) ORDER BY id
  `)
    .all(params);
  return rows.filter(
    ({ scenario_id }) =>
      !/^brief_once_[0-9a-f]{24}_[0-9a-f]{40}$/.test(scenario_id) ||
      (prefix && scenario_id.startsWith(prefix)),
  );
}

export function oneOffBlocks(
  db: Db,
  sessionId: string,
  copy: Copy | null,
  baseTree: string,
  headTree: string,
  completion?: VisualCapturePair[],
) {
  if (!copy) return [];
  const prefix = oneOffPrefix(sessionId, copy);
  const recorded = completion && new Set(completion.map((pair) => pair.head.captureId));
  const rows = db
    .prepare<[string, string, string, string], { scenario_id: string; block_json: string }>(`
    SELECT scenario_id,block_json FROM (
      SELECT scenario_id,block_json,id,row_number() OVER (PARTITION BY scenario_id ORDER BY id DESC) AS position
      FROM proof_captures WHERE session_id=? AND scenario_id GLOB ? AND scenario_revision=1
        AND json_extract(block_json,'$.pairs[0].baseTree')=? AND json_extract(block_json,'$.pairs[0].headTree')=?
    ) WHERE position=1 ORDER BY id DESC LIMIT 16
  `)
    .all(sessionId, prefix + '*', baseTree, headTree);
  return rows.flatMap(({ scenario_id: scenarioId, block_json }) => {
    const parsed = VisualCompareBlock.safeParse(JSON.parse(block_json));
    if (
      !parsed.success ||
      parsed.data.private ||
      !parsed.data.pairs.length ||
      !parsed.data.pairs.every(
        (pair) =>
          !pair.private &&
          pair.scenarioId === scenarioId &&
          pair.scenarioRevision === 1 &&
          pair.baseTree === baseTree &&
          pair.headTree === headTree &&
          (!recorded || recorded.has(pair.head.captureId)),
      )
    )
      return [];
    return [{ scenario: { scenarioId, revision: 1 }, block: parsed.data }];
  });
}

export function captureReceipt(
  db: Db,
  clock: Clock,
  target: WorkspaceTarget,
  trees: { baseTree: string; headTree: string },
  request: ProofCaptureRequest | ProofCaptureOnceRequest,
  operationId: string,
  registeredConfig?: string,
) {
  const requestHash = hashValue([
    'proof.capture',
    target,
    trees.baseTree,
    trees.headTree,
    request,
    registeredConfig ?? null,
  ]);
  const prior = db
    .prepare<
      [string, string],
      {
        request_hash: string;
        state: string;
        block_json: string | null;
      }
    >(`
    SELECT o.request_hash,o.state,c.block_json FROM workbench_operations o
    LEFT JOIN proof_captures c ON c.session_id=? AND c.id=json_extract(o.result_json,'$.capture')
    WHERE o.operation_id=?
  `)
    .get(target.sessionId, operationId);
  if (prior && prior.request_hash !== requestHash)
    throw new ToolRefusal('REVISION_CONFLICT', 'The capture request changed.');
  if (prior && !prior.block_json && prior.state !== 'cancelled')
    throw new ToolRefusal(
      'REQUEST_OUTCOME_UNKNOWN',
      'The previous capture could not be confirmed.',
    );
  let pending = false;
  return {
    replay: prior?.block_json
      ? VisualCompareBlock.parse(JSON.parse(prior.block_json))
      : prior
        ? unavailable('not_run')
        : null,
    begin() {
      const at = clock.nowIso();
      const row = db
        .prepare(`
        INSERT OR IGNORE INTO workbench_operations(operation_id,request_hash,target_json,kind,state,created_at,updated_at)
        VALUES(?,?,?,'proof.capture','running',?,?)
      `)
        .run(operationId, requestHash, JSON.stringify(target), at, at);
      if (!row.changes) throw new ToolRefusal('REVISION_CONFLICT', 'The capture already started.');
      pending = true;
    },
    finish(state: 'succeeded' | 'failed' | 'cancelled', capture?: number | bigint) {
      if (!pending) return;
      const result = capture === undefined ? null : JSON.stringify({ capture: Number(capture) });
      const updated = db
        .prepare(`
        UPDATE workbench_operations SET state=?,result_json=?,updated_at=?
        WHERE operation_id=? AND request_hash=? AND state='running'
      `)
        .run(state, result, clock.nowIso(), operationId, requestHash);
      if (!updated.changes)
        throw new ToolRefusal('REQUEST_OUTCOME_UNKNOWN', 'The capture could not be confirmed.');
      pending = false;
    },
  };
}

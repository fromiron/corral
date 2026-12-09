import {
  type AgentAdapter,
  type AgentSettlement,
  type AgentStartInput,
  ReviewArtifact,
} from '@corral/contracts';
import { type ReviewConfig, runReview, type SnapshotFile } from './reviewer.ts';
import { AcpWorkerLost } from './transport.ts';

export interface AcpBinding extends ReviewConfig {
  roleId: string;
  snapshot(input: AgentStartInput): Promise<readonly SnapshotFile[]>;
  mode?: 'read-only';
  profileModel?: boolean;
}
export function codexReviewer(binding: AcpBinding): AgentAdapter {
  return {
    async start(input, host) {
      if (
        input.role.id !== binding.roleId ||
        input.role.outputContract !== 'review' ||
        (binding.mode ?? 'read-only') !== 'read-only' ||
        !host.reportExternalTurn
      )
        throw Object.assign(new Error('CAPABILITY_DENIED: ACP requires a pinned reviewer role'), {
          code: 'CAPABILITY_DENIED',
        });
      const observe = host.reportExternalTurn;
      if (
        input.harness ||
        input.role.allowedWorkTools.some((name) =>
          ['write_file', 'delete_file', 'move_file', 'run_command'].includes(name),
        )
      )
        throw Object.assign(
          new Error(
            'CAPABILITY_DENIED: ACP requires a snapshot reviewer without a Pi harness or workspace writes',
          ),
          { code: 'CAPABILITY_DENIED' },
        );
      const files = await binding.snapshot(input).catch(() => {
        throw new Error('CAPABILITY_DENIED: fixed review snapshot unavailable');
      });
      observe({ inputTokens: null, outputTokens: null, totalTokens: null });
      const worker = await runReview({
        ...binding,
        mode: 'read-only',
        files,
        model: binding.profileModel ? (input.model.modelId ?? undefined) : undefined,
        prompt: JSON.stringify({
          instruction: input.role.prompt,
          step: input.stepInstruction,
          criteriaVersionId: input.criteriaVersionId,
          inputs: input.inputs,
          output: 'Return only a JSON ReviewArtifact for the supplied target.',
        }),
        observe,
      }).catch(() => {
        throw new Error('CAPABILITY_DENIED: ACP snapshot isolation unavailable');
      });
      let cancelled = false;
      const settlement = worker.result
        .then(async (text) => {
          const review = ReviewArtifact.parse(JSON.parse(text));
          if (
            review.criteriaVersionId !== input.criteriaVersionId ||
            !input.inputs.some((i) => i.artifactVersionId === review.targetArtifactVersionId)
          )
            throw new Error('ACP review target changed');
          const written = await host.invokeTool({
            name: 'write_artifact',
            args: { text: JSON.stringify(review) },
          });
          if (!written.ok) throw new Error('Review artifact refused');
          const submit = await host.invokeTool({
            name: 'submit_result',
            args: { artifactVersionIds: [written.result.artifactVersionId] },
          });
          if (!submit.ok) throw new Error('Review submission refused');
          return { outcome: 'succeeded' } as AgentSettlement;
        })
        .catch(
          (error): AgentSettlement => ({
            outcome: cancelled ? 'cancelled' : 'failed',
            error: 'ACP review did not complete',
            ...(!cancelled && error instanceof AcpWorkerLost
              ? { interruption: { kind: 'adapter_worker_lost' as const } }
              : {}),
            terminationMode:
              error?.message === 'ACP termination unconfirmed'
                ? 'unconfirmed'
                : worker.terminationMode,
          }),
        );
      return {
        cancel: async () => {
          cancelled = true;
          await worker.cancel();
        },
        waitForSettlement: () => settlement,
      };
    },
  };
}

export {
  type CatalogConnect,
  type CatalogDiscovery,
  type CatalogPeer,
  discoverAcpCatalog,
} from './catalog.ts';
export { probeAcpAgent } from './probe.ts';
export {
  ACP_PRESETS,
  type AcpAgent,
  executable as resolveAcpExecutable,
  type ProbeResult,
  registerAcpAgent,
} from './provider.ts';
export {
  acpWriter,
  type BrokeredWriteSession,
  type WriteAudit,
  type WriterBinding,
  type WriterLease,
  type WriterSettlement,
} from './writer.ts';

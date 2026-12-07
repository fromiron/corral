import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { acpWriter, codexReviewer, resolveAcpExecutable } from '@corral/adapter-acp';
import type { AgentAdapter, AgentRole, CommandError } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';
import type { WorkspaceService } from '../files/service.ts';
import { FeatureError } from '../repo-config/routes.ts';
import { type AgentRegistry, requiresWriter } from './service.ts';

const denied = (message: string) => new FeatureError(403, 'CAPABILITY_DENIED', message);

export function externalAgentBinder(
  registry: AgentRegistry,
  files: WorkspaceService,
  directory: string,
) {
  const leases = join(directory, 'writers');
  mkdirSync(leases, { recursive: true, mode: 0o700 });
  function copyRoot(sessionId?: string) {
    const copy = sessionId && files.copyOf(sessionId);
    if (!copy || !sessionId) return null;
    try {
      if (
        files.sessionTrusted(sessionId) &&
        realpathSync.native(copy.worktree) === resolve(copy.worktree)
      )
        return copy.worktree;
    } catch {}
    throw denied('The registered Paddock is unavailable or untrusted');
  }
  function admit(
    roles: readonly AgentRole[],
    sessionId: string | undefined,
    mode: 'mock' | 'live',
  ): { writer: boolean } | { error: CommandError } {
    let writer = false;
    try {
      for (const role of roles) {
        if (!registry.admit(role, true)) continue;
        if (mode === 'mock') throw denied('External ACP processes require live mode');
        if (role.harness || role.skills !== undefined || role.mcpTools?.length)
          throw denied('External ACP agents cannot load a Pi harness');
        const root = copyRoot(sessionId);
        if (requiresWriter(role)) {
          if (!root) throw denied('External ACP writers require a trusted Paddock worktree');
          writer = true;
        }
      }
      return { writer };
    } catch (e) {
      if (e instanceof FeatureError)
        return { error: { code: 'CAPABILITY_DENIED', message: e.message } };
      throw e;
    }
  }
  const adapter: AgentAdapter = {
    async start(input, host) {
      const agent = registry.admit(input.role, true);
      if (!agent || input.mode !== 'live' || input.harness || !host.reportExternalTurn)
        throw denied('External ACP binding unavailable');
      const [command, ...args] = agent.command;
      if (!command) throw denied('Registered ACP executable is unavailable');
      const root = copyRoot(input.sessionId);
      if (!requiresWriter(input.role)) {
        const executable = await resolveAcpExecutable(command);
        if (!executable) throw denied('Registered ACP executable is unavailable');
        const snapshot = await files
          .reviewSnapshot(input.runId, root ? undefined : [])
          .catch((error) => {
            if (
              error instanceof ToolRefusal &&
              error.code === 'LIMIT_REACHED' &&
              error.message.startsWith('ACP snapshot')
            )
              throw error;
            throw denied('Fixed review snapshot unavailable');
          });
        const config = input.role.externalAgentConfig;
        return codexReviewer({
          roleId: input.role.id,
          command: executable,
          args,
          snapshot: async () => snapshot,
          ...(config && {
            settings: [config.model, ...(config.reasoning ? [config.reasoning] : [])],
            onApplied: (setting) =>
              registry.confirmSetting(agent.command, config.model.value, setting),
          }),
        }).start(input, host);
      }
      if (!root || !agent.writeCheckPassed || !files.ownedWorktree(input.runId))
        throw denied('External ACP writer lost its verified worktree');
      let applied = 0;
      const session = await acpWriter(
        {
          mode: 'brokered-write',
          agent: {
            id: agent.agentId,
            command,
            args,
            writeCheckPassed: agent.writeCheckPassed,
          },
          worktreeRoot: root,
          acquireWriter: async (canonicalRoot) => {
            if (
              !input.sessionId ||
              files.worktreeScope(input.sessionId) !== canonicalRoot ||
              !files.ownedWorktree(input.runId)
            )
              return null;
            files.acquireRun(input.runId, input.sessionId, true);
            const marker = join(leases, input.runId);
            try {
              writeFileSync(marker, input.executionId, { flag: 'wx', mode: 0o600 });
            } catch (e) {
              if ((e as NodeJS.ErrnoException).code === 'EEXIST') return null;
              throw e;
            }
            return {
              release: () => unlinkSync(marker),
              retainUncertain: () => files.releaseRun(input.runId, false),
            };
          },
          invokeTool: host.invokeTool,
          reportExternalTurn: host.reportExternalTurn,
          audit: (event) => {
            appendFileSync(
              join(directory, 'writes.jsonl'),
              `${JSON.stringify({
                runId: input.runId,
                executionId: input.executionId,
                attemptNo: input.attemptNo,
                ...event,
              })}\n`,
              { mode: 0o600 },
            );
            if (event.outcome === 'allowed') applied++;
          },
        },
        JSON.stringify({
          instruction: input.role.prompt,
          step: input.stepInstruction,
          inputs: input.inputs,
          criteriaVersionId: input.criteriaVersionId,
          outputContract: input.role.outputContract,
        }),
      );
      const settlement = session.waitForSettlement().then(async (result) => {
        if (result.outcome !== 'succeeded') return result;
        const text =
          result.outputText || (applied ? `ACP applied ${applied} brokered file write(s).` : '');
        if (text) {
          const output = await host.invokeTool({ name: 'write_artifact', args: { text } });
          if (output.ok) {
            const submitted = await host.invokeTool({
              name: 'submit_result',
              args: { artifactVersionIds: [output.result.artifactVersionId] },
            });
            if (submitted.ok) return result;
          }
        }
        return {
          ...result,
          outcome: 'failed' as const,
          error: 'ACP writer did not submit its output',
        };
      });
      return { cancel: session.cancel, waitForSettlement: () => settlement };
    },
  };
  const protectedRuns = () => readdirSync(leases);
  function reconcileUncertainWriter(runId: string) {
    if (!protectedRuns().includes(runId)) throw denied('No ACP writer marker for this run');
    const marker = join(leases, runId);
    files.reconcileUncertainWriter(runId, readFileSync(marker, 'utf8'), () => unlinkSync(marker));
  }
  return { admit, adapter, protectedRuns, reconcileUncertainWriter };
}

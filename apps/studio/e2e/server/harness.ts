import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { type CorralServer, type ServerOptions, startCorralServer } from '@corral/server';
import {
  FAKE_PROFILES,
  fakeOpenAI,
  fauxAssistantMessage,
  fauxToolCall,
} from '@corral/server/testing';
import { ScriptedAgentAdapter, type ScriptedAgentOptions } from '@corral/testkit';
import { type CompatibleEndpoint, startCompatibleEndpoint } from '@corral/testkit/endpoint';
import { test as base, expect, type Page } from '@playwright/test';

// E2E harness: every test gets its own server process state, workspace and SQLite file,
// scripted agents, and a browser that may not reach any host but the local server. Traces are
// kept for failures (playwright.config.ts).

const STUDIO = join(import.meta.dirname, '..', '..', 'dist');

async function removeTestWorkspace(workspace: string, configDir?: string) {
  const generatedRoot = resolve(workspace);
  if (
    dirname(generatedRoot) !== resolve(tmpdir()) ||
    !basename(generatedRoot).startsWith('corral-e2e-')
  )
    throw new Error('E2E cleanup target is outside the generated temporary workspace');
  const cleanupPaths = [generatedRoot, `${generatedRoot}-worktrees`];
  if (configDir) {
    if (resolve(configDir) !== `${generatedRoot}-config`)
      throw new Error('E2E config cleanup target differs from its generated workspace');
    cleanupPaths.push(resolve(configDir));
  }
  // Chromium's Windows profile handles can settle just after the owned process exits.
  for (const path of cleanupPaths)
    await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

export interface Harness {
  readonly server: CorralServer;
  workspace: string;
  /** Opens a Studio path with a fresh session (the bootstrap link). */
  open(path?: string): Promise<void>;
  /** Stops the server like a crash or Ctrl-C, then starts a new one on the same workspace. */
  restart(afterClose?: () => void): Promise<void>;
  /** Console errors and page errors seen so far. */
  errors: string[];
  /** The fake OpenAI behind live runs, when the test asked for live models. */
  fake: Fake | null;
  /** A keyless OpenAI-compatible endpoint on 127.0.0.1, when the test asked for one. */
  endpoint: CompatibleEndpoint | null;
}

export function loadTools(...names: string[]) {
  return fauxAssistantMessage([fauxToolCall('load_tools', { names })], { stopReason: 'toolUse' });
}

type Fake = ReturnType<typeof fakeOpenAI>;
type ProviderTestOptions = Pick<
  ServerOptions,
  'cliSessionImport' | 'providerQuotaReader' | 'meetingBudget' | 'gh'
>;
type LocalIntelligence = NonNullable<Parameters<typeof startCorralServer>[0]['localIntelligence']>;

/**
 * A local AI whose only part is a scripted meeting selector: every message gets the same score
 * per participant, in roster order. It installs nothing.
 */
function scriptedLocalAi(scores: readonly number[]): LocalIntelligence {
  return {
    meeting: {
      select: async (input: { participants: { participantId: string }[] }) => ({
        scores: input.participants.map((participant, index) => ({
          participantId: participant.participantId,
          score: scores[index] ?? 0,
        })),
      }),
    },
    status: () => ({
      release: 'scripted',
      models: { meeting: 'scripted' },
      state: 'ready',
      downloadBytes: null,
      progress: null,
      error: null,
      device: { requested: 'cpu', actual: 'cpu' },
    }),
    close: async () => {},
  } as unknown as LocalIntelligence;
}
type AgentReply =
  | string
  | {
      reply: NonNullable<ScriptedAgentOptions['reply']>;
      beforeReply?: ScriptedAgentOptions['beforeReply'];
      script?: ScriptedAgentOptions['script'];
    }
  | null;

const MET_ASSISTANT = {
  name: 'Secretary',
  face: 'horse',
  revision: 1,
  updatedAt: '2026-12-24T00:00:00.000Z',
};

/** The assistant is chosen already, so the first connected model opens no setup over the test. */
export function meetAssistant(workspace: string) {
  const assistant = join(workspace, '.corral-state', 'assistant.json');
  if (existsSync(assistant)) return;
  mkdirSync(dirname(assistant), { recursive: true });
  writeFileSync(assistant, JSON.stringify(MET_ASSISTANT));
}

async function serve(
  workspace: string,
  replyDelayMs: number,
  fake: Fake | null,
  endpoint: CompatibleEndpoint | null,
  agentReply: AgentReply,
  meetingScores: readonly number[] | null,
  providers: ProviderTestOptions,
  investigations: boolean,
  port = 0,
) {
  if (!existsSync(join(STUDIO, 'index.html'))) {
    throw new Error('Studio is not built: run `pnpm build` before the server E2E tests.');
  }
  meetAssistant(workspace);
  // Only the first start lays the fake models; a restart keeps what the test saved since.
  if (fake && !existsSync(join(workspace, '.corral-state', 'config.json'))) {
    mkdirSync(join(workspace, '.corral-state'), { recursive: true });
    writeFileSync(
      join(workspace, '.corral-state', 'config.json'),
      JSON.stringify(
        endpoint
          ? {
              schemaVersion: '0.1',
              modelProviders: [
                {
                  id: 'local',
                  name: 'Local server',
                  baseUrl: endpoint.baseUrl,
                  access: 'none',
                  models: [{ id: 'llama3.2', contextWindow: 8000, maxOutput: 512 }],
                },
              ],
              modelProfiles: [{ id: 'model-a', provider: 'local', model: 'llama3.2' }],
            }
          : { schemaVersion: '0.1', modelProfiles: FAKE_PROFILES },
      ),
    );
  }
  return startCorralServer({
    ...providers,
    workspace,
    port,
    staticDir: STUDIO,
    // Sessions' working copies stay with the test, never in the user's data directory.
    worktreeRoot: `${workspace}-worktrees`,
    ...(fake ? { live: fake.live } : {}),
    ...(meetingScores ? { localIntelligence: scriptedLocalAi(meetingScores) } : {}),
    agents: new ScriptedAgentAdapter({
      collaborate: investigations,
      turns: 2,
      beforeReply:
        (typeof agentReply === 'object' && agentReply?.beforeReply) ||
        (() => new Promise((done) => setTimeout(done, replyDelayMs))),
      ...(agentReply === null
        ? {}
        : {
            reply: typeof agentReply === 'string' ? () => agentReply : agentReply.reply,
            ...(typeof agentReply === 'object' && agentReply.script
              ? { script: agentReply.script }
              : {}),
            appendNotes: false,
          }),
    }),
  });
}

/** Collects the page's errors, leaving out the one 404 the client reads as "no stored turn". */
export function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  const absentConversationTurns = new Set<string>();
  page.on('response', (response) => {
    absentConversationTurns.delete(response.url());
    // The optional stored turn does not exist before settlement; the client maps
    // this exact GET/404 contract to null. Other resource failures remain errors.
    if (
      response.request().method() === 'GET' &&
      response.status() === 404 &&
      /^\/api\/v1\/runs\/[^/]+\/conversation-turn$/.test(new URL(response.url()).pathname)
    )
      absentConversationTurns.add(response.url());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (
      message.text() ===
        'Failed to load resource: the server responded with a status of 404 (Not Found)' &&
      absentConversationTurns.has(message.location().url)
    )
      return;
    errors.push(message.text());
  });
  return errors;
}

export const test = base.extend<{
  replyDelayMs: number;
  investigations: boolean;
  streamTokensPerSecond: number;
  live: boolean;
  codexLogin: boolean;
  reasoningApi: boolean;
  imageInput: boolean;
  compatibleEndpoint: boolean;
  agentReply: AgentReply;
  meetingScores: readonly number[] | null;
  providerOptions: { setup(workspace: string): ProviderTestOptions } | null;
  corral: Harness;
}>({
  replyDelayMs: [50, { option: true }],
  investigations: [false, { option: true }],
  streamTokensPerSecond: [0, { option: true }],
  live: [false, { option: true }],
  /** Lay a Codex CLI login for the fake OpenAI to borrow. */
  codexLogin: [false, { option: true }],
  reasoningApi: [false, { option: true }],
  imageInput: [false, { option: true }],
  /** Profiles on a keyless OpenAI-compatible endpoint instead of the fake OpenAI. */
  compatibleEndpoint: [false, { option: true }],
  /** Deterministic text or role-specific replies, without provider calls. */
  agentReply: [null, { option: true }],
  /** The meeting selector's score per participant, in place of the local AI; none: analysis off. */
  meetingScores: [null, { option: true }],
  providerOptions: [null, { option: true }],
  corral: async (
    {
      page,
      replyDelayMs,
      streamTokensPerSecond,
      live,
      codexLogin,
      reasoningApi,
      imageInput,
      compatibleEndpoint,
      agentReply,
      investigations,
      meetingScores,
      providerOptions,
    },
    use,
  ) => {
    const workspace = mkdtempSync(join(tmpdir(), 'corral-e2e-'));
    const external: string[] = [];
    await page.route('**/*', (route) => {
      const { hostname, origin } = new URL(route.request().url());
      if (hostname === '127.0.0.1' || hostname === 'localhost') return route.continue();
      external.push(origin);
      return route.abort('blockedbyclient');
    });
    const fake = live
      ? fakeOpenAI({
          configDir: `${workspace}-config`,
          titleFromRequest: true,
          ...(codexLogin ? { codexLogin: {} } : {}),
          reasoningApi,
          imageInput,
          tokensPerSecond: streamTokensPerSecond,
        })
      : null;
    const endpoint = compatibleEndpoint ? await startCompatibleEndpoint() : null;
    const providers = providerOptions?.setup(workspace) ?? {};
    let server = await serve(
      workspace,
      replyDelayMs,
      fake,
      endpoint,
      agentReply,
      meetingScores,
      providers,
      investigations,
    );
    const harness: Harness = {
      get server() {
        return server;
      },
      workspace,
      errors: watchErrors(page),
      fake,
      endpoint,
      async open(path = '/') {
        const token = server.bootstrapUrl.split('#')[1];
        await page.goto(`${server.url}${path}#${token}`);
        // Studio mounts only after redeeming the bootstrap cookie and checking the session. A
        // settings address opens the settings screen, whose narrow form has a bar of its own.
        await expect(
          page.getByRole('banner').or(page.locator('[data-settings-screen]')).first(),
        ).toBeVisible();
      },
      async restart(afterClose) {
        const port = Number(new URL(server.url).port);
        await server.close();
        afterClose?.();
        server = await serve(
          workspace,
          replyDelayMs,
          fake,
          endpoint,
          agentReply,
          meetingScores,
          providers,
          investigations,
          port,
        );
      },
    };
    try {
      await use(harness);
    } finally {
      await server.close();
      await endpoint?.close();
      await removeTestWorkspace(workspace, fake?.configDir);
    }
    expect(external, 'requests to hosts other than the local server').toEqual([]);
  },
});

export { expect };

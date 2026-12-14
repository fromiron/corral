import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ScriptedAgentAdapter, simulatedMeetingNotes, simulatedReply } from '@corral/testkit';
import { startCorralServer } from './app.ts';
import { loadFff } from './files/path-engine.ts';
import { ketchWebSearch } from './ketch.ts';
import { createLiveModels } from './live-models.ts';
import { defaultLocalIntelligence } from './local-ai.ts';
import {
  argumentFailure,
  describeStartupFailure,
  INVALID_PORT,
  parsePort,
} from './startup-errors.ts';

// `pnpm --filter @corral/server start -- --workspace <dir>`
// Each Run explicitly chooses simulated or live agents; search needs a separate opt-in.

const usage =
  'node apps/server/src/main.ts [--workspace <dir>] [--port <number>] [--static <dir>] [--no-live] [--allow-origin <origin>] [--mock-delay <ms>] [--allow-live-search] [--search-request-limit <n>]';

const fail = (line: string): never => {
  console.error(line);
  process.exit(1);
};

const { values } = (() => {
  try {
    return parseArgs({
      options: {
        workspace: { type: 'string', default: process.cwd() },
        port: { type: 'string', default: '4317' },
        static: { type: 'string' },
        'mock-delay': { type: 'string', default: '1500' },
        'allow-origin': { type: 'string', multiple: true, default: [] },
        // Simulated agents only: no sign-in, no model calls.
        'no-live': { type: 'boolean', default: false },
        'allow-live-search': { type: 'boolean', default: false },
        'search-request-limit': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    return fail(argumentFailure(error, '--help'));
  }
})();
if (values.help) {
  console.log(usage);
  process.exit(0);
}
const port = parsePort(values.port) ?? fail(INVALID_PORT);

const delayMs = Number(values['mock-delay']);
const searchLimit = values['search-request-limit'];
const server = await startCorralServer({
  workspace: resolve(values.workspace),
  port,
  agents: new ScriptedAgentAdapter({
    turns: 2,
    simulated: true,
    reply: simulatedReply,
    appendNotes: false,
    beforeReply: () => new Promise((done) => setTimeout(done, delayMs)),
  }),
  ...(values.static ? { staticDir: resolve(values.static) } : {}),
  localIntelligence: defaultLocalIntelligence(),
  simulatedMeetingNotes,
  fff: loadFff,
  extraOrigins: values['allow-origin'],
  ...(values['no-live'] ? {} : { live: createLiveModels() }),
  ...(values['allow-live-search'] && !values['no-live']
    ? {
        inputs: {
          liveSearch: ketchWebSearch(searchLimit === undefined ? undefined : Number(searchLimit)),
        },
      }
    : {}),
}).catch((error: unknown) => fail(describeStartupFailure(error)));

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  await server.close();
  console.log('Corral stopped.');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
console.log(
  `Corral is running. Open this link to start a session (reusable until this server stops):\n  ${server.bootstrapUrl}`,
);

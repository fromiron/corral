import {
  PR_BLOCK_END,
  PR_BLOCK_START,
  type PrBlockInput,
  type PrBodySettings,
} from '@corral/contracts';
import type { PrBlockFunctions } from '../../src/pull-requests/body.ts';

const sectionsOff = (settings: PrBodySettings) =>
  !settings.testing && !settings.proofBrief && !settings.evidence;
export const drawn = (input: unknown, settings: PrBodySettings, headSha: string) =>
  [
    PR_BLOCK_START,
    `## Corral evidence · head ${headSha.slice(0, 7)}`,
    ...(settings.attempts ? ['| Attempt |'] : []),
    JSON.stringify((input as PrBlockInput | null)?.testing ?? 'pending'),
    PR_BLOCK_END,
  ].join('\n');
const digest = (block: string) => 'digest:' + block;
export const scriptedBlock: PrBlockFunctions = {
  locatePrBlock: (body) => {
    const lines = body.replaceAll('\r\n', '\n').split('\n');
    const starts = lines.filter((line) => line === PR_BLOCK_START).length;
    const ends = lines.filter((line) => line === PR_BLOCK_END).length;
    if (!starts && !ends) return { kind: 'none' };
    return starts === 1 && ends === 1 && body.indexOf(PR_BLOCK_START) < body.indexOf(PR_BLOCK_END)
      ? { kind: 'one' }
      : { kind: 'broken' };
  },
  planPrBody: ({ body, input, settings, headSha, whenMissing }) => {
    const text = body.replaceAll('\r\n', '\n');
    const located = scriptedBlock.locatePrBlock(text).kind;
    if (located === 'broken') return { kind: 'skip', reason: 'section_removed' };
    if (located === 'none' && whenMissing !== 'insert')
      return { kind: 'skip', reason: 'no_markers' };
    if (sectionsOff(settings)) return { kind: 'skip', reason: 'sections_off' };
    const block = drawn(input, settings, headSha);
    if (located === 'none')
      return {
        kind: 'write',
        body: (text.trimEnd() ? text.trimEnd() + '\n\n' : '') + block,
        block,
        digest: digest(block),
      };
    const start = text.indexOf(PR_BLOCK_START);
    const end = text.indexOf(PR_BLOCK_END) + PR_BLOCK_END.length;
    return text.slice(start, end) === block
      ? { kind: 'same', digest: digest(block) }
      : {
          kind: 'write',
          body: text.slice(0, start) + block + text.slice(end),
          block,
          digest: digest(block),
        };
  },
  prBlockDigest: digest,
};

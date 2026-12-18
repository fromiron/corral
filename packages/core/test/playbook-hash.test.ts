import { PlaybookContent } from '@corral/contracts';
import { describe, expect, it } from 'vitest';
import { playbookSnapshot } from '../src/playbooks.ts';

const sample: PlaybookContent = {
  version: 1,
  id: 'sample',
  name: 'Check',
  instructions: 'Use reliable sources.',
  skills: [
    {
      resourceHash: '1111111111111111111111111111111111111111111111111111111111111111',
      entry: 'SKILL.md',
    },
  ],
  checkIds: ['lint'],
  independentReview: false,
  userApproval: false,
  parallelInvestigation: false,
};
/** Same data with every object's keys inserted in reverse order. */
function reverseKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).reverse();
    return Object.fromEntries(entries.map(([key, item]) => [key, reverseKeys(item)]));
  }
  return value;
}

describe('playbook identity', () => {
  it('matches independently sorted JSON and SHA-256 for the selected content', () => {
    const book = playbookSnapshot('personal', sample);
    expect(book.hash).toBe('f122798068832be41ec4158c6e5f24c61345ce16fc4cf7e7cdd49864ae71e04b');
    expect(playbookSnapshot('project', PlaybookContent.parse(reverseKeys(sample))).hash).toBe(
      book.hash,
    );
    expect(playbookSnapshot('personal', JSON.parse(JSON.stringify(book.content)))).toEqual(book);
  });

  it('snapshots nested fields and changes identity with an instruction, capability or skill revision', () => {
    const editable = PlaybookContent.parse(sample);
    const book = playbookSnapshot('personal', editable);
    editable.skills[0]!.resourceHash = '2'.repeat(64);
    expect(book.content.skills).toEqual(sample.skills);
    for (const changed of [
      editable,
      { ...sample, instructions: 'Cite primary sources.' },
      { ...sample, parallelInvestigation: true },
      { ...sample, checkIds: [] },
    ]) {
      expect(playbookSnapshot('personal', changed).hash).not.toBe(book.hash);
    }
  });
});

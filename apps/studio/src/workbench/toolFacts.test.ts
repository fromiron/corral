import { expect, it } from 'vitest';
import { commandOutput, failureExcerpt } from './toolFacts.ts';

const NODE_TEST = `
> node --test test/

✖ a token that arrives on the second try still logs in (1.03ms)
ℹ tests 1
ℹ fail 1

✖ failing tests:

test at test/login.test.js:5:1
✖ a token that arrives on the second try still logs in (1.03ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  
  false !== true
  
      at TestContext.<anonymous> (test/login.test.js:8:10)
      at async Test.run (node:internal/test_runner/test:1454:7) {
    code: 'ERR_ASSERTION',
    actual: false
  }`;

it('shows the failing test and what it expected, not the stack or the counts', () => {
  expect(failureExcerpt(NODE_TEST).split('\n').slice(0, 3)).toEqual([
    '✖ a token that arrives on the second try still logs in (1.03ms)',
    '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
    '  false !== true',
  ]);
});

it('shows the end of an output that names no failure', () => {
  expect(failureExcerpt('one\ntwo\nthree\nfour\nfive\n')).toBe('two\nthree\nfour\nfive');
});

it('reads a stored command result, and nothing from a body that is not one', () => {
  expect(commandOutput(JSON.stringify({ exitCode: 1, output: { text: 'broken\n' } }))).toBe(
    'broken',
  );
  expect(commandOutput(JSON.stringify({ output: 'plain' }))).toBe('plain');
  expect(commandOutput(JSON.stringify({ exitCode: 1 }))).toBeNull();
  expect(commandOutput('not json')).toBeNull();
  expect(commandOutput(null)).toBeNull();
});

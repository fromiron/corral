import { defineProject } from 'vitest/config';
import { testTimeout } from '../../vitest.defaults.ts';

export default defineProject({
  test: {
    testTimeout,
    name: 'code-intelligence',
    include: ['test/**/*.test.ts'],
  },
});

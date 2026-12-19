import { DEFAULT_GATES } from '@corral/core';
import { requireApproval } from './approval.ts';

DEFAULT_GATES['model.request'] = requireApproval;
await import('../../src/main.ts');

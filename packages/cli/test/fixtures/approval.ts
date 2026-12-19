import { DEFAULT_GATES } from '@corral/core';
export const requireApproval: (typeof DEFAULT_GATES)['model.request'] = [
  ...DEFAULT_GATES['model.request'],
  {
    id: 'decision',
    version: 1,
    check: ({ projection }) =>
      Object.keys(projection.modelCalls).length === 0
        ? {
            kind: 'require_approval',
            approval: 'user_action',
            limit: { kind: 'no_progress', used: 6, max: 6 },
          }
        : { kind: 'allow' },
  },
];

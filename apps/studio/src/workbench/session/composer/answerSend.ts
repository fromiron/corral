import type { AnswerAsRequest } from '@corral/react/components';
import { useRef, useState } from 'react';
import { createOwnSender, type OwnSendDeps } from './noteSend.ts';

export function useAnswerSender(deps: OwnSendDeps & { unconfirmed: string }): AnswerAsRequest {
  const latest = useRef(deps);
  latest.current = deps;
  const [send] = useState(() => {
    const own = createOwnSender(() => latest.current);
    return async (requestId: string, text: string) => {
      const outcome = await own.send(`answer:${requestId}`, false, async () => {
        const now = latest.current;
        const how = now.how('send');
        if (now.unavailable(how.intent, false))
          return { kind: 'refused' as const, reason: now.refusalText('other') };
        return {
          body: text,
          intent: how.intent,
          delivery: how.delivery,
          steerTarget: now.steerTarget(),
          references: [],
          attachments: [],
          images: [],
          permissionMode: undefined,
          revision: 0,
        };
      });
      if (outcome.kind === 'accepted') return null;
      return outcome.kind === 'refused' ? outcome.reason : latest.current.unconfirmed;
    };
  });
  return send;
}

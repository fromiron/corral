import type { AnswerAsRequest } from '@corral/react/components';
import { useRef, useState } from 'react';
import { createOwnSender, type OwnSendDeps } from './noteSend.ts';

export function useAnswerSender(deps: OwnSendDeps & { unconfirmed: string }): AnswerAsRequest {
  const latest = useRef(deps);
  latest.current = deps;
  const [send] = useState(() => {
    const own = createOwnSender(() => latest.current);
    const answer: AnswerAsRequest = async (requestId, text, answerLayout) => {
      const outcome = await own.send(`answer:${requestId}`, false, async () => {
        const now = latest.current;
        const how = now.how('queue');
        if ((how.intent !== 'next' && how.intent !== 'queue') || now.unavailable(how.intent, false))
          return { kind: 'refused' as const, reason: now.refusalText('other') };
        return {
          body: text,
          answerLayout,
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
    return answer;
  });
  return send;
}

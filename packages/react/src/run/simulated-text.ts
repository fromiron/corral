import type { RunProjection } from '@corral/core';
import { useCallback } from 'react';
import { useTranslations } from 'use-intl';

// The simulated agents write fixed English (packages/testkit/src/simulated-reply.ts) and records
// keep it as written.
const REPLY =
  /^Simulated response from .+\. No model was called\. This example demonstrates the conversation flow; connect a model for an answer to your request\.$/;
const OPTION = /^Simulation: follow the example reply from (.+)\.$/;
const FIXED = {
  'Simulation: no model was called. This is not a verified answer.': 'conclusion',
  'All claims': 'allClaims',
  'Simulation: review a proposal and hand it off to a work session.': 'issue',
  'No model was called. These example minutes do not establish agreement.': 'noAgreement',
  'Try the meeting handoff in simulation': 'goal',
  'Review and edit this example before adopting it.': 'scope',
  'Actual model analysis or implementation': 'excludedScope',
  'A work session receives the decision you explicitly adopted.': 'criterion',
  'This fixed example does not evaluate your conversation.': 'risk',
  'Check the adopted decision in the target work session.': 'action',
  'Simulation: whose example reply to follow?': 'pointTitle',
  'Example reply': 'pointTopic',
  'No model was called': 'noModel',
  'Simulation: these notes are a fixed example and do not evaluate your conversation.': 'noteText',
} as const;

const isFixed = (text: string): text is keyof typeof FIXED => Object.hasOwn(FIXED, text);

export function useSimulatedText(
  mode: RunProjection['mode'] | undefined,
): (text: string) => string {
  const t = useTranslations('SimulatedReply');
  return useCallback(
    (text) => {
      if (mode !== 'mock') return text;
      if (REPLY.test(text)) return t('reply');
      const name = OPTION.exec(text)?.[1];
      if (name) return t('option', { name });
      return isFixed(text) ? t(FIXED[text]) : text;
    },
    [t, mode],
  );
}

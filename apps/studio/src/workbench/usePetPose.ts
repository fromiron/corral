import type { MeetingAnswerView } from '@corral/contracts';
import type { PetPose } from '@corral/react/components';
import { useState } from 'react';
import { FAILED_ANSWER } from './session/composer/meeting.tsx';

export function usePetPose(status: MeetingAnswerView['status']): PetPose | undefined {
  const [watched] = useState(status === 'running' || status === 'waiting');
  if (status === 'running') return 'running';
  if (FAILED_ANSWER.has(status)) return 'failed';
  return watched && status === 'answered' ? 'jumping' : undefined;
}

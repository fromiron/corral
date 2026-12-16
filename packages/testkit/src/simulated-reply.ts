import type {
  AgentStartInput,
  MeetingBoardState,
  MeetingLiveNotesDocument,
  MeetingMinutesDocument,
} from '@corral/contracts';

/** User-facing fixtures; diagnostic echoes remain the scripted adapter's test default. */
export function simulatedReply(_turn: number, input: AgentStartInput): string {
  if (input.role.id === 'participant' && input.role.name === 'Secretary') {
    if (input.role.prompt.includes('Synthesize one concise answer')) {
      const conclusion = 'Simulation: no model was called. This is not a verified answer.';
      return input.role.prompt.includes('"unverified"')
        ? JSON.stringify({ conclusion, evidence: [], dissent: [], unverified: ['All claims'] })
        : conclusion;
    }
    const minutes: MeetingMinutesDocument = {
      issues: ['Simulation: review a proposal and hand it off to a work session.'],
      claims: [],
      agreements: [],
      remainingDissent: [],
      unverifiedFacts: ['No model was called. These example minutes do not establish agreement.'],
      candidates: [
        {
          candidateId: 'simulation_example',
          content: {
            goal: 'Try the meeting handoff in simulation',
            scope: ['Review and edit this example before adopting it.'],
            excludedScope: ['Actual model analysis or implementation'],
            acceptanceCriteria: ['A work session receives the decision you explicitly adopted.'],
            remainingDissent: [],
            evidence: [],
            risks: ['This fixed example does not evaluate your conversation.'],
            actions: ['Check the adopted decision in the target work session.'],
            rejectedAlternatives: [],
          },
        },
      ],
    };
    return JSON.stringify(minutes);
  }
  return `Simulated response from ${input.role.name}. No model was called. This example demonstrates the conversation flow; connect a model for an answer to your request.`;
}

export function simulatedMeetingNotes(request: {
  roundId: string;
  answers: { roundId: string; participantId: string; name: string }[];
  board: MeetingBoardState;
}): string {
  const notes: MeetingLiveNotesDocument = {
    decisionPoints: [],
    agreements: [],
    remainingDissent: [],
    unverifiedFacts: [],
  };
  if (request.board.cards.some((card) => card.text.startsWith('Simulation:')))
    return JSON.stringify(notes);
  const [first, second] = request.answers.filter((answer) => answer.roundId === request.roundId);
  if (first && second)
    notes.decisionPoints.push({
      title: 'Simulation: whose example reply to follow?',
      topic: 'Example reply',
      importance: 'core',
      options: [first, second].map(({ name, roundId, participantId }) => ({
        title: name,
        text: `Simulation: follow the example reply from ${name}.`,
        sources: [{ roundId, participantId }],
      })),
    });
  notes.unverifiedFacts.push({
    title: 'No model was called',
    text: 'Simulation: these notes are a fixed example and do not evaluate your conversation.',
  });
  return JSON.stringify(notes);
}

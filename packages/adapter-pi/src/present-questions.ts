export function presentQuestionIds(stateText: string | undefined): string[] {
  if (!stateText) return [];
  try {
    const questions = JSON.parse(stateText).questions as { questionId?: unknown }[] | undefined;
    return (questions ?? []).flatMap((q) =>
      typeof q.questionId === 'string' ? [q.questionId] : [],
    );
  } catch {
    return [];
  }
}

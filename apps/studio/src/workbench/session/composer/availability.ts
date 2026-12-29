import { type ModelChoice, STEER_TEXT_MAX } from '@corral/contracts';
import { REQUEST_TEXT_MAX, type SessionAdvisor, type SessionIntent } from '@corral/core';
import { modelNotReady, reasoningUnsupported } from '../../modelChoice.ts';
import type { ProfileInfo } from '../../useModels.ts';

// Whether the composer can send now, and why not: models, the live runtime, and the
// items this intent cannot carry.

/** A run starts with at most this many references, text attachments and images together. */
export const START_ITEMS_MAX = 20;

/**
 * How many references, text attachments and images a new or next request has over the limit
 * (features/composer-flow.md "합류 대상"); 0 for any other send, which starts no run.
 */
export function startItemsOver(
  intent: SessionIntent,
  draft: {
    references: readonly unknown[];
    attachments: readonly unknown[];
    images: readonly unknown[];
  },
): number {
  if (intent !== 'next' && intent !== 'queue') return 0;
  return Math.max(
    0,
    draft.references.length + draft.attachments.length + draft.images.length - START_ITEMS_MAX,
  );
}

export const requestTextLimit = (intent: SessionIntent) =>
  intent === 'steer' ? STEER_TEXT_MAX : REQUEST_TEXT_MAX;

export function requestTextCount(intent: SessionIntent, text: string) {
  const max = requestTextLimit(intent);
  if (text.length < max * 0.9) return null;
  return { length: text.length, max, over: Math.max(0, text.length - max) };
}

export function composerAvailability({
  intent,
  runMode,
  live,
  profiles,
  choice,
  advisor,
  choiceUnread,
  draft,
  steerTarget,
  loading,
}: {
  intent: SessionIntent;
  runMode: 'mock' | 'live';
  live: boolean;
  profiles: ProfileInfo[] | null;
  choice: ModelChoice;
  advisor: SessionAdvisor | null;
  choiceUnread: boolean;
  draft: {
    attachmentsBusy: boolean;
    imagesBusy: boolean;
    attachments: readonly unknown[];
    images: readonly unknown[];
    references: readonly unknown[];
    chips: readonly unknown[];
    missingChips: readonly unknown[];
    text: string;
  };
  steerTarget: string;
  /** The run's record is not read yet, so where Send goes is not known. */
  loading: boolean;
}) {
  const { attachmentsBusy, imagesBusy } = draft;
  const imageCount = draft.images.length;
  const chipCount = draft.chips.length;
  const missingChipCount = draft.missingChips.length;
  const forNewRun = intent === 'next' || intent === 'queue';
  const unreadChoice = forNewRun && choiceUnread;
  const modelBlocked =
    forNewRun && !choiceUnread && profiles !== null && modelNotReady(choice, profiles, runMode);
  const profile = profiles?.find((p) => p.profileId === choice.modelProfile);
  const reasoningBlocked =
    forNewRun && !unreadChoice && !modelBlocked && reasoningUnsupported(choice, profiles, runMode);
  const advisorReasoningBlocked =
    forNewRun &&
    !!advisor?.reasoning &&
    !modelNotReady(advisor, profiles, runMode) &&
    reasoningUnsupported(advisor, profiles, runMode);
  const liveUnavailable = runMode === 'live' && !live && forNewRun;
  const unavailable =
    liveUnavailable ||
    attachmentsBusy ||
    imagesBusy ||
    loading ||
    unreadChoice ||
    modelBlocked ||
    reasoningBlocked ||
    advisorReasoningBlocked ||
    missingChipCount > 0 ||
    startItemsOver(intent, draft) > 0 ||
    (requestTextCount(intent, draft.text)?.over ?? 0) > 0 ||
    (intent === 'steer' && !steerTarget);
  // Items this intent does not carry share one notice and one wording (#89). Text attachments
  // ride every send; references and images a new or a next request (features/composer-flow.md
  // "합류 대상").
  const heldForNew = [
    ...(chipCount && !forNewRun ? (['references'] as const) : []),
    ...(imageCount > 0 && !forNewRun ? (['images'] as const) : []),
  ];
  return {
    modelBlocked,
    profile,
    reasoningBlocked,
    advisorReasoningBlocked,
    liveUnavailable,
    unavailable,
    heldForNew,
  };
}

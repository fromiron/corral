export { type Bundle, bundledManifest, validBundle } from './bundle.ts';
export { BundleBusyError, type BundleBusyReason } from './busy.ts';
export {
  type Backend,
  type Device,
  type EmbedRequest,
  type EmbedTask,
  type EngineOptions,
  type EngineState,
  type EngineStatus,
  LocalEmbeddingEngine,
  TASK_PREFIX,
} from './engine/engine.ts';
export {
  builtHelperPath,
  type HelperCommand,
  type HelperLauncher,
  type HelperProcess,
  helperFileName,
  spawnHelper,
} from './engine/helper.ts';
export {
  createLocalIntelligence,
  type LocalAiStatus,
  type LocalIntelligence,
  type LocalIntelligenceOptions,
} from './factory.ts';
export {
  bundleDir,
  type InstallOptions,
  type InstallProgress,
  type InstallState,
  installBundle,
  installState,
  removeMeetingReleases,
} from './install.ts';
export {
  isExactBoardDuplicate,
  meetingQuantityContext,
  meetingTextOverlap,
  noteSequence,
} from './meeting/note-features.ts';
export {
  blendedScores,
  LocalMeetingSelector,
  MEETING_PREPROCESS_VERSION,
  type MeetingEngine,
  meetingTexts,
  meetingTurnReference,
} from './meeting/selector.ts';
export {
  cpuThreads,
  dataBase,
  defaultLocalAiDir,
  runtimeTarget,
} from './platform.ts';

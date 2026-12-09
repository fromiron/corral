import type { RunCompletionFact } from '@corral/contracts';

const cues = {
  succeeded: new URL('../assets/notification-completion.mp3', import.meta.url).href,
  failed: new URL('../assets/notification-input.mp3', import.meta.url).href,
};
let context: AudioContext | undefined;
const buffers = new Map<string, Promise<AudioBuffer>>();
const playingUntil = new Map<string, number>();

function load(context: AudioContext, url: string) {
  const cached = buffers.get(url);
  if (cached) return cached;
  const decoded = fetch(url)
    .then((response) => response.arrayBuffer())
    .then((data) => context.decodeAudioData(data))
    .catch((error) => {
      buffers.delete(url);
      throw error;
    });
  buffers.set(url, decoded);
  return decoded;
}

export function unlockCompletionAudio() {
  if (typeof AudioContext === 'undefined') return;
  try {
    context ??= new AudioContext();
    if (context.state !== 'running') void context.resume().catch(() => {});
    for (const url of Object.values(cues)) void load(context, url).catch(() => {});
  } catch {}
}

export async function playCompletionAudio(
  outcome: RunCompletionFact['outcome'],
  enabled: () => boolean,
) {
  const player = context;
  if (!player || player.state !== 'running') return;
  const url = cues[outcome];
  try {
    const decoded = await load(player, url);
    if (
      !enabled() ||
      player.state !== 'running' ||
      player.currentTime < (playingUntil.get(url) ?? 0)
    )
      return;
    const source = player.createBufferSource();
    source.buffer = decoded;
    source.connect(player.destination);
    source.start();
    playingUntil.set(url, player.currentTime + decoded.duration);
  } catch {}
}

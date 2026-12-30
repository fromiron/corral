import type { AnnotateBridge, AnnotateHoverDetail } from '../../../desktop/src/annotate-bridge.ts';

interface Dwell {
  id: string;
  confirmed: boolean;
  ready: boolean;
  requested: boolean;
  detail: AnnotateHoverDetail | null;
}

export function createHoverReader(
  bridge: AnnotateBridge,
  show: (detail: AnnotateHoverDetail | null) => void,
  canRead: () => boolean,
) {
  let current: Dwell | null = null;
  let pending = false;
  let timer: number | undefined;
  let shown: AnnotateHoverDetail | null = null;
  const draw = (detail: AnnotateHoverDetail | null) => {
    if (detail === shown) return;
    shown = detail;
    show(detail);
  };
  const clear = () => {
    window.clearTimeout(timer);
    current = null;
    draw(null);
  };
  const read = () => {
    const dwell = current;
    if (!dwell?.confirmed || !dwell.ready || !canRead()) return;
    if (dwell.requested) return draw(dwell.detail);
    if (pending) return;
    pending = true;
    dwell.requested = true;
    const answer = (detail: AnnotateHoverDetail | null) => {
      pending = false;
      if (dwell === current) dwell.detail = detail;
      read();
    };
    void bridge.hoverDetail(dwell.id).then(answer, () => answer(null));
  };
  return {
    clear,
    hold() {
      if (current) current.confirmed = false;
    },
    confirm(id: string | undefined, source: 'pointer' | 'moving' | 'keys') {
      if (current && current.id !== id) clear();
      if (!id || source === 'moving') return;
      if (!current) {
        const keyboard = source === 'keys';
        const dwell = { id, confirmed: true, ready: keyboard, requested: false, detail: null };
        current = dwell;
        if (!keyboard)
          timer = window.setTimeout(() => {
            dwell.ready = true;
            read();
          }, 250);
      }
      current.confirmed = true;
      read();
    },
  };
}

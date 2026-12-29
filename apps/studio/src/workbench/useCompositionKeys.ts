import { type KeyboardEvent, useRef } from 'react';

export function useCompositionKeys() {
  const composing = useRef(false);
  const processKey = useRef<number | null>(null);
  return {
    start() {
      composing.current = true;
    },
    end() {
      composing.current = false;
    },
    isComposing() {
      return composing.current;
    },
    owns(event: KeyboardEvent<HTMLTextAreaElement>) {
      const active = composing.current || event.nativeEvent.isComposing;
      const replay = processKey.current === event.timeStamp;
      processKey.current = active && event.keyCode === 229 ? event.timeStamp : null;
      if (active || event.keyCode === 229) return true;
      if (!replay || (event.key !== 'Enter' && event.key !== 'Escape')) return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
  };
}

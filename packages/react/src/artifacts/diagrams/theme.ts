import { useSyncExternalStore } from 'react';

const DARK = '(prefers-color-scheme: dark)';

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'style'],
  });
  const media = window.matchMedia(DARK);
  media.addEventListener('change', onChange);
  return () => {
    observer.disconnect();
    media.removeEventListener('change', onChange);
  };
}

function snapshot() {
  const root = document.documentElement;
  const tokens = Array.from(root.style)
    .filter((name) => name.startsWith('--'))
    .map((name) => `${name}:${root.style.getPropertyValue(name)}`)
    .join(';');
  return `${root.className}|${tokens}|${window.matchMedia(DARK).matches}`;
}

export const useThemeKey = () => useSyncExternalStore(subscribe, snapshot, () => '');

import { lazyRouteComponent } from '@tanstack/react-router';

export const SessionScreen = lazyRouteComponent(
  () => import('./pages/session/SessionPage.tsx'),
  'SessionPage',
);

export function prepareSessionScreen() {
  void SessionScreen.preload?.();
}

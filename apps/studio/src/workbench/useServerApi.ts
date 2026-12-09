import type { HttpOptions } from '@corral/client';
import { useMemo } from 'react';
import { useServices } from '../services.tsx';
import { sessionFetch } from '../sessionConnection.ts';

const options = { baseUrl: '', fetch: sessionFetch };
export function useServerApi<T>(Api: new (options: HttpOptions) => T) {
  const { mode } = useServices();
  return useMemo(() => (mode === 'server' ? new Api(options) : null), [mode, Api]);
}

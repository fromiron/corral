import { createContext } from 'react';

export const StopCommandContext = createContext<(() => void) | null>(null);

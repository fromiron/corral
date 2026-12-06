import { createContext, type ReactNode } from 'react';

export interface AnswerHost {
  openFile?: (path: string, line?: number) => Promise<void> | void;
  canvas?: (html: string) => ReactNode;
}

export const AnswerHostContext = createContext<AnswerHost>({});

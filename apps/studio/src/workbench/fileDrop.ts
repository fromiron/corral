import {
  createContext,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
  useContext,
  useRef,
  useState,
} from 'react';

export type Intake = (files: File[], pasted?: boolean) => void | boolean | Promise<boolean | void>;

export interface FileDrop {
  dragging: boolean;
  intake: RefObject<Intake | null>;
}

export const FileDropContext = createContext<FileDrop | null>(null);

const carriesFiles = (transfer: DataTransfer | null) =>
  Boolean(transfer && [...transfer.types].includes('Files'));

const takenInside = (event: DragEvent<HTMLElement>) =>
  event.target instanceof Element && event.target.closest('[data-takes-files]') !== null;

if (typeof window !== 'undefined') {
  window.addEventListener('dragover', (event) => {
    if (!carriesFiles(event.dataTransfer) || event.defaultPrevented) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  });
  window.addEventListener('drop', (event) => {
    if (carriesFiles(event.dataTransfer)) event.preventDefault();
  });
}

export function useFileDropArea() {
  const [dragging, setDragging] = useState(false);
  const intake = useRef<Intake | null>(null);
  const handlers = {
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!carriesFiles(event.dataTransfer)) return;
      if (takenInside(event) || !intake.current) {
        setDragging(false);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      setDragging(true);
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) return;
      setDragging(false);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      setDragging(false);
      if (!carriesFiles(event.dataTransfer) || takenInside(event)) return;
      event.preventDefault();
      const files = [...event.dataTransfer.files];
      if (files.length) intake.current?.(files);
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (event.key === 'Escape') setDragging(false);
    },
  };
  return { drop: { dragging, intake } satisfies FileDrop, handlers };
}

export function useComposerDrop() {
  const outer = useContext(FileDropContext);
  const local = useFileDropArea();
  const drop = outer ?? local.drop;
  return {
    drop,
    dropProps: { dropping: drop.dragging, ...(outer ? {} : { dropHandlers: local.handlers }) },
  };
}

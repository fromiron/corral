export const diagnosticProcesses = ['main', 'renderer', 'server'] as const;
export const diagnosticReasons = [
  'crashed',
  'killed',
  'oom',
  'launch-failed',
  'unexpected-exit',
  'unresponsive',
] as const;

export const diagnosticSteps = [
  'start-server',
  'open-workspace',
  'open-conversation',
  'open-brief',
  'open-settings',
  'recover-window',
] as const;
export type DesktopDiagnosticStep = (typeof diagnosticSteps)[number];

export interface DesktopDiagnosticEvent {
  timestamp: string;
  version: string;
  process: (typeof diagnosticProcesses)[number];
  reason: (typeof diagnosticReasons)[number];
  lastStep?: DesktopDiagnosticStep;
}

export interface DesktopDiagnosticsBridge {
  preview(): Promise<DesktopDiagnosticEvent[]>;
  export(preview: DesktopDiagnosticEvent[]): Promise<'saved' | 'cancelled' | 'changed'>;
}

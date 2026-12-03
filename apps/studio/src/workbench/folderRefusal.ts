import { ApiError } from '@corral/client';
import { useTranslations } from 'use-intl';

type Reason =
  | 'TARGET_NOT_FOUND'
  | 'SCHEMA_INVALID'
  | 'CAPABILITY_DENIED'
  | 'REVISION_CONFLICT'
  | 'relative'
  | 'notFolder'
  | 'unreadable';

const CODES: readonly string[] = [
  'TARGET_NOT_FOUND',
  'SCHEMA_INVALID',
  'CAPABILITY_DENIED',
  'REVISION_CONFLICT',
];

const REFUSALS_SHARING_A_CODE: Readonly<Record<string, Reason>> = {
  'the folder path must be absolute': 'relative',
  'that path is not a folder': 'notFolder',
  'Corral cannot read that folder': 'unreadable',
};

export function useFolderRefusal() {
  const t = useTranslations('Projects.folderRefused');
  return (failure: unknown): string => {
    if (failure instanceof ApiError) {
      const reason =
        REFUSALS_SHARING_A_CODE[failure.message] ??
        (CODES.includes(failure.code) ? (failure.code as Reason) : undefined);
      if (reason) return t(reason);
    }
    return t('other', { message: failure instanceof Error ? failure.message : String(failure) });
  };
}

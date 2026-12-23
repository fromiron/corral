export const STACKED_TABLE = {
  table: '@max-lg:block',
  head: '@max-lg:hidden',
  body: '@max-lg:block',
  row: '@max-lg:grid @max-lg:grid-cols-[auto_minmax(0,1fr)_auto] @max-lg:items-center @max-lg:border-b @max-lg:py-2 @max-lg:*:border-b-0 @max-lg:*:py-0.5',
  wide: '@max-lg:col-span-full',
} as const;

export const STACKED_CHOSEN_ROW =
  '@max-lg:rounded-lg @max-lg:bg-active @max-lg:[&>td]:bg-transparent';

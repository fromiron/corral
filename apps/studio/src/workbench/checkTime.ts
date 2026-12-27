export function checkTime(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(globalThis.document?.documentElement.lang || undefined, {
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(date);
}

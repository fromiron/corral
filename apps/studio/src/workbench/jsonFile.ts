// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it removes.
const UNSAFE_FILE_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f\u007f]+/g;
const RESERVED_FILE_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

export function jsonFileName(name: string, kind: string): string {
  const safe = name
    .replace(UNSAFE_FILE_CHARACTERS, '-')
    .trim()
    .replace(/^[-.\s]+|[-.\s]+$/g, '');
  if (!safe) return `${kind}.json`;
  return `${RESERVED_FILE_NAME.test(safe) ? `${safe}-${kind}` : safe}.json`;
}

export function downloadJson(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

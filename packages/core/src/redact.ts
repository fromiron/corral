// One rule for text that came from tools and is shown or handed on: credential-looking values are
// masked, the workspace folders become `[workspace]` and any other absolute path becomes `[path]`.
// Pure, so the server's check output and the advisor's review input stay the same rule.

/**
 * Masks credentials and replaces workspace and other absolute paths, in that order. A path inside
 * a workspace keeps its relative part (`[workspace]/src/a.ts`).
 */
export function redactCredentialsAndPaths(
  raw: string,
  workspaceRoots: readonly string[],
  {
    preserveLines = false,
    additionalPathPattern,
  }: {
    preserveLines?: boolean;
    additionalPathPattern?: RegExp;
  } = {},
): string {
  let text = raw;
  for (const root of workspaceRoots) if (root) text = text.split(root).join('[workspace]');
  const credentialMask = '[credential redacted]';
  text = text
    .replace(/(bearer\s+)[\w.+/=-]+/gi, '$1[redacted]')
    .replace(/\b(?:sk-|rt-|eyJ)[\w.-]{8,}/g, '[redacted]')
    .replace(/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}/g, '[redacted]')
    .replace(
      /(?:["']|\b)[\w-]*(?:token|secret|password|api[_-]?key)[\w-]*["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\S+)/gis,
      (value) => (preserveLines ? value.replace(/[^\r\n]+/g, credentialMask) : credentialMask),
    );
  if (additionalPathPattern) text = text.replace(additionalPathPattern, '[path]');
  return text
    .replace(/"\\\\[^\\/\r\n"]+\\[^\\/\r\n"]+(?:\\[^\r\n"]*)?"/g, '"[path]"')
    .replace(/'\\\\[^\\/\r\n']+\\[^\\/\r\n']+(?:\\[^\r\n']*)?'/g, "'[path]'")
    .replace(/`\\\\[^\\/\r\n`]+\\[^\\/\r\n`]+(?:\\[^\r\n`]*)?`/g, '`[path]`')
    .replace(
      /\\\\[^\s\\/:<>"'|*?]+(?:\\[^\\\r\n/:<>"'|*?]+(?=\\(?!\\)))*\\(?:(?:(?!(?:[^\s\\/:<>"'|*?]*\.(?=[A-Za-z0-9]{1,10}(?![A-Za-z0-9]))\d{0,9}[A-Za-z][A-Za-z0-9]{0,9}|[^\s\\/:<>"'|*?]*[^\s\\/:<>"'|*?\d.]\.\d{3,10})[.!?]?(?:$|[\s"'<>|,;)\]}]))[^\s\\/:<>"'|*?]+ )+[^\s\\/:<>"'|*?]+(?:\.[A-Za-z0-9]{1,10})+(?![A-Za-z0-9_])|[^\s\\/:<>"'|*?]*[^\s\\/:<>"'|*?.,;!?)\]}]|[^\s\\/:<>"'|*?]+)\\?/g,
      '[path]',
    )
    .replace(/(?:[A-Za-z]:\\|(?<![:/\w\]])\/)(?:[^\s:<>"'|]+[\\/])*[^\s:<>"'|]*/g, '[path]');
}

export function redactPortableText(text: string): string {
  return redactCredentialsAndPaths(text, [], {
    preserveLines: true,
    additionalPathPattern: /\bfile:\/\/[^\s<>"']+/gi,
  });
}

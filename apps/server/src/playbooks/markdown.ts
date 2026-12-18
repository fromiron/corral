import { PlaybookContent, PlaybookFileId } from '@corral/contracts';

export function readPlaybook(text: string): PlaybookContent {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  if (!match || text.includes('\0')) throw new Error('Invalid Playbook header');
  const fields: Record<string, unknown> = Object.create(null);
  for (const line of match[1]!.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [, key, raw] = /^([a-zA-Z][a-zA-Z0-9]*):[ \t]*(.+?)\s*$/.exec(line) ?? [];
    if (!key || !raw || key === 'instructions' || Object.hasOwn(fields, key))
      throw new Error('Invalid or duplicate Playbook field');
    fields[key] = (key === 'name' || key === 'id') && !raw.startsWith('"') ? raw : JSON.parse(raw);
  }
  const content = PlaybookContent.parse({
    skills: [],
    checkIds: [],
    independentReview: false,
    userApproval: false,
    parallelInvestigation: false,
    ...fields,
    instructions: match[2]!,
  });
  PlaybookFileId.parse(content.id);
  return content;
}

export function writePlaybook(input: PlaybookContent) {
  const { instructions, ...fields } = PlaybookContent.parse(input);
  const rows = Object.entries(fields).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
  return ['---', ...rows, '---', instructions, ''].join('\n');
}

import { ReadBatchArgs, type ToolOutcome, type ToolProposal } from '@corral/contracts';
import { utf8ToBytes } from '@noble/hashes/utils.js';

const size = (value: unknown) => utf8ToBytes(JSON.stringify(value)).length;

export async function readBatch(
  args: Record<string, unknown>,
  invoke: (proposal: ToolProposal) => Promise<ToolOutcome>,
) {
  const items: Record<string, unknown>[] = [];
  for (const item of ReadBatchArgs.parse(args).items) {
    const limit = Math.min(item.limit ?? 1024, Math.floor((7600 - size(item.path ?? '')) / 6));
    const reply = await invoke(
      item.query === undefined
        ? { name: 'read_file', args: { ...item, limit } }
        : { name: 'list_files', args: item },
    );
    if (!reply.ok) {
      items.push({ ok: false, code: reply.error.code });
      continue;
    }
    const { contextSource: _source, ...value } = reply.result;
    if (Array.isArray(value.files)) {
      const files: unknown[] = [];
      let bytes = 0;
      for (const file of value.files) {
        bytes += size(file) + 1;
        if (bytes > 7500) break;
        files.push(file);
      }
      items.push({
        ok: true,
        files,
        truncated: !!value.truncated || files.length !== value.files.length,
      });
    } else {
      items.push(
        size(value) <= 8000
          ? { ok: true, ...value }
          : { ok: false, code: 'LIMIT_REACHED', toolCallId: reply.toolCallId },
      );
    }
  }
  return { items };
}

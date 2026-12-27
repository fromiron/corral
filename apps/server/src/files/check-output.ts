import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import type { PreparationOutput, VerificationReport } from '@corral/contracts';
import { redactCredentialsAndPaths } from '@corral/core';

/** Redact complete bounded lines before retaining head/tail, including split UTF-8/tokens. */
export class CheckOutput {
  static forCommand(suppressed: boolean, paths: string[], secrets?: string[]) {
    return suppressed ? null : new CheckOutput(paths, secrets);
  }

  private readonly digest = createHash('sha256');
  private bytes = 0;
  private readonly head = Buffer.alloc(16384);
  private readonly tail = Buffer.alloc(16384);
  private keptBytes = 0;
  private truncated = false;
  private readonly streams = new Map<
    string,
    { decoder: StringDecoder; line: string; oversized: boolean }
  >();
  private readonly paths: string[];
  private readonly secrets: string[];
  constructor(paths: string[], secrets: string[] = []) {
    this.paths = paths.filter(Boolean).sort((a, b) => b.length - a.length);
    this.secrets = secrets
      .flatMap((secret) => secret.split(/\r?\n/))
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
  }

  add(source: string, chunk: Buffer) {
    this.bytes += chunk.length;
    this.digest.update(chunk);
    const stream = this.streams.get(source) ?? {
      decoder: new StringDecoder('utf8'),
      line: '',
      oversized: false,
    };
    this.streams.set(source, stream);
    const parts = stream.decoder.write(chunk).split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (!stream.oversized) {
        stream.line += parts[i];
        if (Buffer.byteLength(stream.line) > 8192) {
          stream.oversized = true;
          stream.line = '';
          this.truncated = true;
        }
      }
      if (i < parts.length - 1) {
        this.keep(stream.oversized ? '[oversized line omitted]\n' : `${stream.line}\n`);
        stream.line = '';
        stream.oversized = false;
      }
    }
  }

  private keep(raw: string) {
    for (const secret of this.secrets) raw = raw.split(secret).join('[redacted]');
    const text = redactToolText(raw, this.paths);
    const bytes = Buffer.from(text);
    const offset = Math.min(this.keptBytes, this.head.length);
    const copied = bytes.copy(this.head, offset);
    const from = Math.max(copied, bytes.length - this.tail.length);
    const start = Math.max(0, this.keptBytes + from - this.head.length) % this.tail.length;
    const end = bytes.copy(this.tail, start, from) + from;
    if (end < bytes.length) bytes.copy(this.tail, 0, end);
    this.keptBytes += bytes.length;
    if (this.keptBytes > 32768) this.truncated = true;
  }

  finish(): VerificationReport['output'] {
    for (const stream of this.streams.values()) {
      if (stream.oversized) this.keep('[oversized line omitted]\n');
      else if (stream.line) this.keep(stream.line + stream.decoder.end());
    }
    return this.snapshot();
  }

  private retainedText() {
    const kept = Math.min(this.keptBytes, this.head.length);
    const rest = this.keptBytes - kept;
    if (rest <= this.tail.length)
      return Buffer.concat([this.head.subarray(0, kept), this.tail.subarray(0, rest)]).toString(
        'utf8',
      );
    const at = rest % this.tail.length;
    const tail = Buffer.concat([this.tail.subarray(at), this.tail.subarray(0, at)]);
    let start = 0;
    while ((tail.readUInt8(start) & 0xc0) === 0x80) start++;
    const head = new StringDecoder('utf8').write(this.head);
    return `${head}\n[output omitted]\n${tail.toString('utf8', start)}`;
  }

  /** Current complete lines, bounded/redacted exactly like the final report. */
  snapshot(): VerificationReport['output'] {
    return {
      text: this.retainedText(),
      bytes: this.bytes,
      hash: this.digest.copy().digest('hex'),
      truncated: this.truncated,
    };
  }
}

export function redactToolText(raw: string, paths: string[]) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI terminal escapes from check output
  const text = raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  return redactCredentialsAndPaths(text, paths);
}

export class PreparationDiagnostics {
  private readonly retained = new Map<
    string,
    { sessionId: string; text: string; truncated: boolean }
  >();
  retain(
    sessionId: string,
    id: string,
    { text, truncated }: Pick<VerificationReport['output'], 'text' | 'truncated'>,
  ) {
    this.retained.delete(id);
    this.retained.set(id, { sessionId, text, truncated });
    if (this.retained.size > 64) {
      const oldest = this.retained.keys().next().value;
      if (oldest) this.retained.delete(oldest);
    }
  }

  read(sessionId: string, id: string): PreparationOutput {
    const item = this.retained.get(id);
    if (!item || item.sessionId !== sessionId) return { available: false };
    this.retain(sessionId, id, item);
    return { available: true, text: item.text, truncated: item.truncated };
  }

  clear(sessionId?: string) {
    if (sessionId === undefined) return this.retained.clear();
    for (const [id, item] of this.retained)
      if (item.sessionId === sessionId) this.retained.delete(id);
  }
}

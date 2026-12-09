import { redactToolText } from './check-output.ts';

const MAX_OUTPUT = 300;

export class GitReceiptOutput {
  private readonly roots: string[];
  private pending: string | null = '';
  private kept = '';
  private message = 'Git did not complete the change.';

  constructor(root: string) {
    this.roots = [root];
  }

  write(text: string) {
    for (const [index, part] of text.split('\n').entries()) {
      if (index > 0) this.endLine();
      if (this.pending !== null)
        this.pending =
          this.pending.length + part.length <= MAX_OUTPUT + 1 ? this.pending + part : null;
    }
  }

  private endLine() {
    const raw = this.pending?.replace(/\r$/, '');
    this.pending = '';
    if (raw === undefined || raw.length > MAX_OUTPUT) return;
    const line = redactToolText(raw, this.roots);
    if (line.length > MAX_OUTPUT) return;
    this.kept = this.kept ? `${this.kept}\n${line}` : line;
    while (this.kept.length > MAX_OUTPUT) this.kept = this.kept.slice(this.kept.indexOf('\n') + 1);
    if (line.trim()) this.message = this.kept;
  }

  finish(): string {
    if (this.pending) this.endLine();
    return this.message;
  }
}

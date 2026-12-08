import { randomUUID } from 'node:crypto';
import type { OpenPreviewCandidate, PortCandidate } from '@corral/contracts';
import { ToolRefusal } from '@corral/core';

const authorities = ['http://localhost:', 'http://127.0.0.1:', 'http://0.0.0.0:'];

class PortParser {
  private escape: 'text' | 'esc' | 'csi' | 'osc' | 'oscEsc' = 'text';
  private phase: 'prefix' | 'port' | 'skip' = 'prefix';
  private prefix = '';
  private readonly decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  private digits = 0;
  private port = 0;

  private readonly found: (port: number) => void;
  constructor(found: (port: number) => void) {
    this.found = found;
  }

  write(chunk: string | Buffer) {
    const text = typeof chunk === 'string' ? chunk : this.decoder.decode(chunk, { stream: true });
    for (const c of text) {
      if (this.control(c)) continue;
      const space = c === ' ' || c === '\n' || c === '\t' || c === '\r';
      if (this.phase === 'port') {
        if (c >= '0' && c <= '9' && this.digits < 5) {
          this.digits++;
          this.port = this.port * 10 + Number(c);
          continue;
        }
        if (
          (space || c === '/' || c === '?' || c === '#') &&
          this.port >= 1024 &&
          this.port <= 65535
        )
          this.found(this.port);
        this.phase = 'skip';
      }
      if (space) {
        this.phase = 'prefix';
        this.prefix = '';
      } else if (this.phase === 'prefix') {
        this.prefix += c.toLowerCase();
        if (authorities.includes(this.prefix)) {
          this.phase = 'port';
          this.digits = 0;
          this.port = 0;
        } else if (!authorities.some((a) => a.startsWith(this.prefix))) {
          this.phase = 'skip';
          this.prefix = '';
        }
      }
    }
  }

  end() {
    this.write(this.decoder.decode() + '\n');
  }

  private control(c: string) {
    switch (this.escape) {
      case 'osc':
      case 'oscEsc':
        if (c === '\x07' || c === '\x9c' || (this.escape === 'oscEsc' && c === '\\'))
          this.escape = 'text';
        else this.escape = c === '\x1b' ? 'oscEsc' : 'osc';
        return true;
      case 'csi':
        if (c >= '@' && c <= '~') this.escape = 'text';
        return true;
      case 'esc':
        this.escape = c === '[' ? 'csi' : c === ']' ? 'osc' : 'text';
        return true;
      default:
        if (c === '\x1b') this.escape = 'esc';
        else if (c === '\x9b') this.escape = 'csi';
        else if (c === '\x9d') this.escape = 'osc';
        return this.escape !== 'text';
    }
  }
}

type Owner = Pick<PortCandidate, 'ownerId' | 'ownerKind' | 'ownerLabel' | 'copyGeneration'>;
export interface CandidateOutput {
  write(stream: 'stdout' | 'stderr', chunk: string | Buffer): void;
  end(stream: 'stdout' | 'stderr'): void;
  close(): void;
}

export class PreviewCandidates {
  private readonly sessions = new Map<string, PortCandidate[]>();
  private readonly listeners = new Map<string, Set<() => void>>();

  private readonly generation: (sessionId: string) => number | undefined;
  private readonly now: () => string;
  private readonly newId: () => string;
  constructor(
    generation: (sessionId: string) => number | undefined,
    now: () => string,
    newId: () => string = () => `candidate_${randomUUID()}`,
  ) {
    this.generation = generation;
    this.now = now;
    this.newId = newId;
  }

  observe(sessionId: string, owner: Owner): CandidateOutput {
    let active = true;
    const found = (port: number) => {
      const items = this.sessions.get(sessionId) ?? [];
      if (
        items.length >= 8 ||
        items.some((candidate) => candidate.port === port && candidate.ownerId === owner.ownerId) ||
        this.generation(sessionId) !== owner.copyGeneration
      )
        return;
      items.push({ ...owner, id: this.newId(), port, observedAt: this.now() });
      this.sessions.set(sessionId, items);
      this.changed(sessionId);
    };
    const streams = { stdout: new PortParser(found), stderr: new PortParser(found) };
    return {
      write: (stream, chunk) => {
        if (active) streams[stream].write(chunk);
      },
      end: (stream) => {
        if (active) streams[stream].end();
      },
      close: () => {
        if (!active) return;
        active = false;
        this.remove(
          sessionId,
          (c) =>
            c.ownerId === owner.ownerId &&
            c.ownerKind === owner.ownerKind &&
            c.copyGeneration === owner.copyGeneration,
        );
      },
    };
  }

  refresh(sessionId: string) {
    const generation = this.generation(sessionId);
    this.remove(sessionId, (c) => c.copyGeneration !== generation);
  }

  invalidate(sessionId: string) {
    this.sessions.delete(sessionId);
    this.changed(sessionId);
  }

  list(sessionId: string) {
    return (this.sessions.get(sessionId) ?? []).map((candidate) => ({ ...candidate }));
  }

  require(sessionId: string, input: OpenPreviewCandidate) {
    const candidate = this.sessions
      .get(sessionId)
      ?.find(
        (c) =>
          c.id === input.candidateId &&
          c.ownerKind === input.ownerKind &&
          c.copyGeneration === input.copyGeneration,
      );
    if (!candidate || this.generation(sessionId) !== candidate.copyGeneration)
      throw new ToolRefusal('CAPABILITY_DENIED', 'Preview candidate is no longer available');
    return candidate;
  }

  onChange(sessionId: string, listener: () => void) {
    const listeners = this.listeners.get(sessionId) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(sessionId, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.listeners.delete(sessionId);
    };
  }

  private remove(sessionId: string, match: (item: PortCandidate) => boolean) {
    const items = this.sessions.get(sessionId);
    if (!items) return;
    const kept = items.filter((c) => !match(c));
    if (kept.length === items.length) return;
    if (kept.length) this.sessions.set(sessionId, kept);
    else this.sessions.delete(sessionId);
    this.changed(sessionId);
  }

  private changed(sessionId: string) {
    for (const listener of this.listeners.get(sessionId) ?? []) listener();
  }
}

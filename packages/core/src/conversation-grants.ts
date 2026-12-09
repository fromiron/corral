import type { ConversationGrant } from '@corral/contracts';
import { redactPortableText } from './redact.ts';
import type { ConversationGrantKey, RunStore, StoredConversationGrant } from './store/run-store.ts';

export function grantDisplaySummary(text: string) {
  const preview = text.replace(
    /((?:^|[\s"'`])(?:--?[\w-]*(?:token|secret|password|api[-_]?key|credential|authorization)["'`]?[\s=]+|authorization:\s*))[\s\S]+$/iu,
    '$1[redacted]',
  );
  return redactPortableText(preview).replace(/\s+/gu, ' ').trim().slice(0, 200);
}

export function sameGrantKey(a: ConversationGrantKey, b: ConversationGrantKey) {
  return (
    a.sessionId === b.sessionId &&
    a.fingerprint === b.fingerprint &&
    a.policyIdentity === b.policyIdentity &&
    a.targetIdentity === b.targetIdentity
  );
}

export class ConversationGrants {
  private readonly store: RunStore;
  private readonly isCurrent: (grant: StoredConversationGrant) => boolean;
  constructor(store: RunStore, isCurrent: (grant: StoredConversationGrant) => boolean) {
    this.store = store;
    this.isCurrent = isCurrent;
  }

  private active(sessionId: string, fingerprint?: string) {
    return this.store.listConversationGrants(sessionId, fingerprint).filter((grant) => {
      if (this.isCurrent(grant)) return true;
      this.store.retireConversationGrant(
        sessionId,
        grant.originRunId,
        grant.approvalId,
        'superseded',
      );
      return false;
    });
  }

  list(sessionId: string): ConversationGrant[] {
    const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return this.store.transaction(() =>
      this.active(sessionId)
        .sort(
          (a, b) =>
            compare(b.grantedAt, a.grantedAt) ||
            compare(a.originRunId, b.originRunId) ||
            compare(a.approvalId, b.approvalId),
        )
        .map(({ originRunId, approvalId, fingerprint, target, grantedAt, summary }) => ({
          originRunId,
          approvalId,
          fingerprint,
          target,
          grantedAt,
          summary: summary ?? (grantDisplaySummary(target.name ?? target.tool) || target.tool),
        })),
    );
  }

  find(key: ConversationGrantKey) {
    return this.active(key.sessionId, key.fingerprint).find((grant) => sameGrantKey(grant, key));
  }

  mint(grant: StoredConversationGrant) {
    const previous = this.find(grant);
    if (previous)
      this.store.retireConversationGrant(
        grant.sessionId,
        previous.originRunId,
        previous.approvalId,
        'superseded',
      );
    this.store.putConversationGrant(grant);
  }
}

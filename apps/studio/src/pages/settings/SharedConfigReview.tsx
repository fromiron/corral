import type { SharedConfigStatus, SharedItem } from '@corral/contracts';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Badge,
  fontWeights,
} from '@corral/react/components';
import { lazy, type RefObject, Suspense, useState } from 'react';
import { useTranslations } from 'use-intl';
import { failureText, shortHash } from '../../workbench/automation.ts';
import { SettingsFormDialog } from './SettingsRow.tsx';
import {
  changeOf,
  itemKey,
  itemName,
  itemText,
  kindOf,
  removedItems,
  SHARED_KINDS,
} from './sharedConfigItems.ts';

const FileDiff = lazy(() =>
  import('../changes/ReviewPage.tsx').then((module) => ({ default: module.FileDiff })),
);

const semibold = { fontVariationSettings: fontWeights.semibold };
const PRE = 'max-h-64 overflow-auto rounded-lg bg-muted p-2 font-mono text-caption';

export function SharedConfigReview({
  status,
  setupCommand,
  returnFocus,
  onClose,
  onMoved,
  onTrust,
}: {
  status: SharedConfigStatus;
  setupCommand?: string | null;
  returnFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onMoved: () => void;
  onTrust: (expectedHash: string) => Promise<'trusted' | 'moved'>;
}) {
  const t = useTranslations('SharedConfig');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hash = status.diskHash;
  const removed = removedItems(status);
  const inputs = changedInputs(status);
  const trust = async () => {
    if (!hash) return;
    setBusy(true);
    setError('');
    try {
      if ((await onTrust(hash)) === 'moved') {
        setError(t('dialog.moved'));
        onMoved();
      }
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingsFormDialog
      title={t(status.state === 'changed' ? 'dialog.titleChanged' : 'dialog.title')}
      dirty={false}
      busy={busy}
      error={error}
      cancelLabel={t('dialog.cancel')}
      submitLabel={t(setupCommand ? 'dialog.trustAndRun' : 'dialog.trust')}
      submitDisabled={!hash}
      {...(returnFocus ? { returnFocus } : {})}
      onClose={onClose}
      onSubmit={() => void trust()}
    >
      <div className="flex flex-col gap-0.5 text-caption text-muted-foreground">
        <p className="break-all" title={hash ?? undefined}>
          {t('dialog.version', { hash: shortHash(hash) })}
        </p>
        {status.trustedHash && status.trustedHash !== hash ? (
          <p className="break-all" title={status.trustedHash}>
            {t('dialog.was', { hash: shortHash(status.trustedHash) })}
          </p>
        ) : null}
      </div>
      <p data-shared-config-hint className="text-body text-muted-foreground">
        {t(setupCommand ? 'dialog.setupHint' : 'dialog.hint')}
      </p>
      {setupCommand ? (
        <code className="whitespace-pre-wrap break-all rounded-lg bg-muted p-2 font-mono text-caption">
          {setupCommand}
        </code>
      ) : null}
      {SHARED_KINDS.map((kind) => {
        const items = status.items.filter((item) => kindOf(item.kind, item.path) === kind);
        const gone = removed.filter((item) => kindOf(item.kind, item.path) === kind);
        if (!items.length && !gone.length) return null;
        return (
          <section key={kind} className="flex flex-col gap-1" aria-label={t(`kinds.${kind}`)}>
            <h4 className="text-body" style={semibold}>
              {t(`kinds.${kind}`)}
            </h4>
            <Accordion className="-mx-3 w-[calc(100%+1.5rem)]">
              {items.map((item) => (
                <ReviewItem key={itemKey(item)} status={status} item={item} />
              ))}
              {gone.map((item) => (
                <AccordionItem key={`removed:${itemKey(item)}`} value={`removed:${itemKey(item)}`}>
                  <AccordionTrigger>
                    <ItemTitle item={item} change="removed" />
                  </AccordionTrigger>
                  <AccordionContent>
                    {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long definition scrolls inside itself and must be reachable by keyboard */}
                    <pre tabIndex={0} className={PRE}>
                      {itemText(item)}
                    </pre>
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </section>
        );
      })}
      {inputs.length ? (
        <section className="flex flex-col gap-1" aria-label={t('dialog.inputs')}>
          <h4 className="text-body" style={semibold}>
            {t('dialog.inputs')}
          </h4>
          <Accordion className="-mx-3 w-[calc(100%+1.5rem)]">
            {inputs.map((input) => (
              <AccordionItem key={input.key} value={input.key}>
                <AccordionTrigger>
                  <span className="break-all font-mono text-caption">{input.path}</span>
                </AccordionTrigger>
                <AccordionContent>
                  {input.before !== undefined && input.after !== undefined ? (
                    <Suspense fallback={null}>
                      <FileDiff
                        path={input.path}
                        loadKey={`${hash}:${input.key}`}
                        load={async () => ({
                          before: { kind: 'text', text: input.before ?? '' },
                          after: { kind: 'text', text: input.after ?? '' },
                        })}
                      />
                    </Suspense>
                  ) : (
                    // biome-ignore lint/a11y/noNoninteractiveTabindex: a long file scrolls inside itself and must be reachable by keyboard
                    <pre tabIndex={0} className={PRE}>
                      {input.after}
                    </pre>
                  )}
                </AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>
      ) : null}
      <section className="flex flex-col gap-1" aria-label={t('dialog.commands')}>
        <h4 className="text-body" style={semibold}>
          {t('dialog.commands')}
        </h4>
        {status.commands.length ? (
          <ul className="flex flex-col gap-2">
            {status.commands.map((command) => (
              <li key={command.id} className="flex min-w-0 flex-col gap-0.5">
                <span className="text-caption text-muted-foreground">
                  {command.name} · <span className="font-mono">{command.id}</span>
                </span>
                <code className="break-all text-caption">{command.argv.join(' ')}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-caption text-muted-foreground">{t('dialog.noCommands')}</p>
        )}
      </section>
    </SettingsFormDialog>
  );
}

function changedInputs(status: SharedConfigStatus) {
  return Object.entries(status.entries ?? {}).flatMap(([key, entry]) => {
    const before = status.previousEntries?.[key];
    if (before?.digest === entry.digest) return [];
    return Object.entries(entry.inputs)
      .filter(([path, input]) => before?.inputs[path]?.hash !== input.hash)
      .map(([path, input]) => ({
        key: `${key}:${path}`,
        path,
        before: before?.inputs[path]?.text,
        after: input.text,
      }));
  });
}

function ItemTitle({
  item,
  change,
}: {
  item: SharedItem;
  change: 'added' | 'changed' | 'removed' | null;
}) {
  const t = useTranslations('SharedConfig');
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2 text-left">
      <span className="min-w-0 truncate">{itemName(item)}</span>
      <span className="break-all font-mono text-caption text-muted-foreground">{item.path}</span>
      {change ? (
        <Badge color={change === 'removed' ? 'red' : 'amber'}>{t(`change.${change}`)}</Badge>
      ) : null}
    </span>
  );
}

function ReviewItem({ status, item }: { status: SharedConfigStatus; item: SharedItem }) {
  const change = changeOf(status, item);
  const before =
    change === 'changed'
      ? status.trustedItems.find((other) => itemKey(other) === itemKey(item))
      : undefined;
  return (
    <AccordionItem value={itemKey(item)}>
      <AccordionTrigger>
        <ItemTitle item={item} change={change} />
      </AccordionTrigger>
      <AccordionContent>
        {before ? (
          <Suspense fallback={null}>
            <FileDiff
              path={item.path}
              loadKey={`${status.diskHash}:${itemKey(item)}`}
              load={async () => ({
                before: { kind: 'text', text: itemText(before) },
                after: { kind: 'text', text: itemText(item) },
              })}
            />
          </Suspense>
        ) : (
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a long definition scrolls inside itself and must be reachable by keyboard
          <pre tabIndex={0} className={PRE}>
            {itemText(item)}
          </pre>
        )}
      </AccordionContent>
    </AccordionItem>
  );
}

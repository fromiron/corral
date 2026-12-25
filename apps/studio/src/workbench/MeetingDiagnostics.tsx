import { Button, SwapLabel } from '@corral/react/components';
import { useState } from 'react';
import { useTranslations } from 'use-intl';

export function MeetingDiagnostics({ text }: { text: string }) {
  const t = useTranslations('Meetings');
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <details className="text-caption">
      <summary>{t('diagnostics')}</summary>
      <pre className="select-text whitespace-pre-wrap wrap-anywhere py-2">{text}</pre>
      <Button
        variant="tertiary"
        onClick={async () => {
          setCopied(false);
          setFailed(false);
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setFailed(false);
          } catch {
            setFailed(true);
          }
        }}
      >
        <SwapLabel labels={[t('copyDiagnostics'), t('diagnosticsCopied')]} shown={copied ? 1 : 0} />
      </Button>
      {failed ? <p role="status">{t('diagnosticsCopyFailed')}</p> : null}
    </details>
  );
}

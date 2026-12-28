import { Button, SwapLabel } from '@corral/react/components';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';

export function MeetingDiagnostics({ text }: { text: string }) {
  const t = useTranslations('Meetings');
  const content = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    setStatus('idle');
    try {
      await navigator.clipboard.writeText(text);
      setStatus('copied');
    } catch {
      // Leave exactly the diagnostic selected for manual copy if both methods fail.
      const selection = window.getSelection();
      if (selection && content.current) {
        selection.selectAllChildren(content.current);
        try {
          if (document.execCommand('copy')) {
            selection.removeAllRanges();
            setStatus('copied');
            return;
          }
        } catch {
          // Some hosts also disable selection-based copying.
        }
      }
      setStatus('failed');
    }
  };
  return (
    <details className="text-caption">
      <summary>{t('diagnostics')}</summary>
      <pre ref={content} className="select-text whitespace-pre-wrap wrap-anywhere py-2">
        {text}
      </pre>
      <Button type="button" variant="tertiary" onClick={copy}>
        <SwapLabel
          labels={[t('copyDiagnostics'), t('diagnosticsCopied')]}
          shown={status === 'copied' ? 1 : 0}
        />
      </Button>
      {status === 'failed' ? <p role="status">{t('diagnosticsCopyFailed')}</p> : null}
    </details>
  );
}

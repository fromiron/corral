import { copyText } from '@corral/react';
import { Button, SwapLabel } from '@corral/react/components';
import { useRef, useState } from 'react';
import { useTranslations } from 'use-intl';

export function MeetingDiagnostics({ text }: { text: string }) {
  const t = useTranslations('Meetings');
  const content = useRef<HTMLPreElement>(null);
  const [result, setResult] = useState<{ text: string; copied: boolean } | null>(null);
  const copied = result?.text === text ? result.copied : null;
  const copy = async () => {
    setResult(null);
    setResult({ text, copied: await copyText(text, content.current) });
  };
  return (
    <details className="text-caption">
      <summary>{t('diagnostics')}</summary>
      <pre ref={content} className="select-text whitespace-pre-wrap wrap-anywhere py-2">
        {text}
      </pre>
      <Button
        type="button"
        variant="tertiary"
        className="pointer-coarse:min-h-11"
        onClick={() => void copy()}
      >
        <SwapLabel labels={[t('copyDiagnostics'), t('diagnosticsCopied')]} shown={copied ? 1 : 0} />
      </Button>
      {copied === false ? (
        <p role="status" className="mt-1">
          {t('diagnosticsCopyFailed')}
        </p>
      ) : null}
    </details>
  );
}

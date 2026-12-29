import {
  TEXT_ATTACHMENT_MAX_BYTES,
  TEXT_ATTACHMENT_MAX_COUNT,
  type TextAttachment,
  textAttachmentKey,
} from '@corral/contracts';
import { createTextAttachment, validTextAttachments } from '@corral/core';
import { Button } from '@corral/react/components';
import { Quote, X } from '@corral/react/icons';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  type AttachRefusal,
  isPdfFile,
  isTextFile,
  PDF_REFUSALS,
  type RefusedFile,
} from './attachmentIntake.ts';
import { AttachmentSource } from './context/ContextAttachments.tsx';
import { PDF_MAX_BYTES, PdfTextError, pdfText } from './pdfExtract.ts';

const ACCEPTED_FILES =
  'text/*,.txt,.md,.json,.csv,.ts,.tsx,.js,.jsx,.py,.css,.html,.xml,.yaml,.yml,.log,.toml,.sql,.go,.rs,.java,.c,.cpp,.h,.sh,.pdf,application/pdf';

type AttachmentProblem =
  | 'attachmentError'
  | 'pdfEncrypted'
  | 'pdfNoText'
  | 'pdfTooLarge'
  | 'pdfTextTooLong'
  | 'pdfUnreadable';
const LEGACY_PROBLEMS: Partial<Record<AttachRefusal, AttachmentProblem>> = {
  pdfEncrypted: 'pdfEncrypted',
  pdfNoText: 'pdfNoText',
  pdfTooLarge: 'pdfTooLarge',
  pdfTextTooLong: 'pdfTextTooLong',
  pdfUnreadable: 'pdfUnreadable',
};
class AttachmentRefusal extends Error {
  readonly reason: AttachRefusal;
  constructor(reason: AttachRefusal) {
    super(reason);
    this.reason = reason;
  }
}

async function pdfAttachment(file: File) {
  if (file.size > PDF_MAX_BYTES) throw new AttachmentRefusal('pdfTooLarge');
  const text = await pdfText(new Uint8Array(await file.arrayBuffer())).catch((error: unknown) => {
    throw new AttachmentRefusal(
      error instanceof PdfTextError ? PDF_REFUSALS[error.reason] : 'pdfUnreadable',
    );
  });
  if (new TextEncoder().encode(text).length > TEXT_ATTACHMENT_MAX_BYTES)
    throw new AttachmentRefusal('pdfTextTooLong');
  return createTextAttachment(file.name, 'application/pdf', text);
}

async function fileAttachment(file: File) {
  if (isPdfFile(file)) return pdfAttachment(file);
  if (!isTextFile(file)) throw new AttachmentRefusal('unsupported');
  if (file.size > TEXT_ATTACHMENT_MAX_BYTES) throw new AttachmentRefusal('textTooLarge');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  const mime =
    file.type === 'application/json' || file.type === 'text/markdown' || file.type === 'text/csv'
      ? file.type
      : 'text/plain';
  return createTextAttachment(file.name, mime, text);
}

export function useTextReads({
  value,
  onChange,
  onLoading,
}: {
  value: TextAttachment[];
  onChange(value: TextAttachment[]): void;
  onLoading(loading: boolean): void;
}) {
  const epoch = useRef(0);
  const latest = useRef({ value, onChange, onLoading });
  latest.current = { value, onChange, onLoading };
  const [loading, setLoading] = useState(false);
  useEffect(
    () => () => {
      epoch.current += 1;
    },
    [],
  );
  const read = async (files: File[]): Promise<RefusedFile[]> => {
    if (!files.length) return [];
    const owner = ++epoch.current;
    setLoading(true);
    latest.current.onLoading(true);
    try {
      const results = await Promise.all(
        files.map(async (file) => {
          try {
            return { item: await fileAttachment(file) };
          } catch (caught) {
            const reason = caught instanceof AttachmentRefusal ? caught.reason : 'notText';
            return { refused: { name: file.name, reason } satisfies RefusedFile };
          }
        }),
      );
      if (epoch.current !== owner) return [];
      const refused = results.flatMap((result) => (result.refused ? [result.refused] : []));
      const added = results.flatMap((result) => (result.item ? [result.item] : []));
      if (!added.length) return refused;
      const next = [
        ...new Map(
          [...latest.current.value, ...added].map((item) => [textAttachmentKey(item), item]),
        ).values(),
      ];
      if (!validTextAttachments(next))
        return [
          ...refused,
          ...added.map((item) => ({ name: item.name, reason: 'textLimit' as const })),
        ];
      latest.current.onChange(next);
      return refused;
    } finally {
      if (epoch.current === owner) {
        setLoading(false);
        latest.current.onLoading(false);
      }
    }
  };
  return { loading, read };
}

export function TextAttachmentPicker({
  value,
  onChange,
  onLoading,
  disabled,
  enabled,
  inputRef,
  hideList = false,
}: {
  value: TextAttachment[];
  onChange(value: TextAttachment[]): void;
  onLoading(loading: boolean): void;
  disabled: boolean;
  enabled: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  hideList?: boolean;
}) {
  const t = useTranslations('Composer');
  const input = useRef<HTMLInputElement>(null);
  const { loading, read } = useTextReads({ value, onChange, onLoading });
  const [error, setError] = useState<AttachmentProblem | null>(null);
  async function attach(files: File[]) {
    setError(null);
    if (files.length + value.length > TEXT_ATTACHMENT_MAX_COUNT) {
      setError('attachmentError');
      return;
    }
    const [first] = await read(files);
    if (first) setError(LEGACY_PROBLEMS[first.reason] ?? 'attachmentError');
  }
  return (
    <div className="flex flex-col gap-1">
      <input
        ref={inputRef ?? input}
        type="file"
        multiple
        accept={ACCEPTED_FILES}
        aria-label={t('attachText')}
        className="sr-only"
        tabIndex={-1}
        disabled={disabled || !enabled || loading}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = '';
          if (files.length) void attach(files);
        }}
      />
      <div className="flex flex-wrap gap-1">
        {!inputRef ? (
          <Button
            type="button"
            variant="ghost"
            disabled={disabled || !enabled || loading || value.length >= TEXT_ATTACHMENT_MAX_COUNT}
            onClick={() => input.current?.click()}
          >
            {t(loading ? 'attachmentLoading' : 'attachText')}
          </Button>
        ) : null}
        {!hideList &&
          value.map((item) => (
            <Button
              key={textAttachmentKey(item)}
              type="button"
              variant="tertiary"
              disabled={disabled || loading}
              aria-label={t('removeAttachment', { name: item.name })}
              onClick={() =>
                onChange(
                  value.filter((entry) => textAttachmentKey(entry) !== textAttachmentKey(item)),
                )
              }
            >
              {item.name} · {item.bytes} B ×
            </Button>
          ))}
      </div>
      {error ? (
        <p role="alert" className="text-caption text-destructive">
          {t(error)}
        </p>
      ) : null}
    </div>
  );
}

export function TextAttachmentList({ attachments }: { attachments: TextAttachment[] }) {
  const t = useTranslations('Composer');
  return (
    <ul aria-label={t('attachments')} className="mt-2 flex flex-col gap-1 text-caption">
      {attachments.map((item) => (
        <li key={textAttachmentKey(item)}>
          <details>
            <summary className="cursor-pointer">
              {item.name} · {item.bytes} B
            </summary>
            <p className="mt-1 text-muted-foreground">
              {t('attachmentHash')}: <code className="select-text break-all">{item.sha256}</code>
            </p>
            {item.provenance ? <AttachmentSource source={item.provenance} /> : null}
            <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-lg fill-group p-2">
              {item.text}
            </pre>
          </details>
        </li>
      ))}
    </ul>
  );
}

const QUOTE_CHIP_LENGTH = 40;

export const isQuote = (item: TextAttachment) =>
  item.provenance?.kind === 'reply' || item.provenance?.kind === 'meeting_answer';

export function quoteWords(item: TextAttachment) {
  const words = quoteOpening(item.text);
  if (item.provenance?.kind !== 'meeting_answer') return words;
  const speaker = item.name.replace(/\.txt$/, '');
  return { text: `${speaker}: ${words.text}`, opening: `${speaker} · ${words.opening}` };
}

/**
 * A quote's text on one line and its opening: the first 40 characters as a reader counts them
 * (grapheme clusters, so a joined emoji or a syllable of conjoining jamo is never cut).
 */
export function quoteOpening(value: string) {
  const text = value.replace(/\s*[\r\n]+\s*/g, ' ');
  const characters =
    typeof Intl.Segmenter === 'function'
      ? [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map(
          (part) => part.segment,
        )
      : [...text];
  const opening =
    characters.length > QUOTE_CHIP_LENGTH
      ? `${characters.slice(0, QUOTE_CHIP_LENGTH).join('')}…`
      : text;
  return { text, opening };
}

/** A reply quote in the chip row: its mark and opening words; the whole passage is its name. */
export function QuoteChip({
  item,
  disabled,
  onRemove,
}: {
  item: TextAttachment;
  disabled?: boolean;
  onRemove(): void;
}) {
  const t = useTranslations('Composer');
  const { text, opening } = quoteWords(item);
  return (
    <li className="flex max-w-full items-center gap-1 rounded-lg bg-hover py-0.5 pr-0.5 pl-2 text-caption">
      <Quote className="size-3 shrink-0 text-muted-foreground" />
      <span aria-hidden="true" className="truncate" title={text}>
        {opening}
      </span>
      <span className="sr-only">{`${t('quote')}: ${text}`}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-compact"
        disabled={disabled}
        aria-label={t('removeQuote', { text: opening })}
        onClick={onRemove}
      >
        <X />
      </Button>
    </li>
  );
}

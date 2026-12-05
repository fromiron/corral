import {
  Badge,
  Banner,
  BannerDescription,
  BannerTitle,
  Button,
  fontWeights,
} from '@corral/react/components';
import { Bot, ExternalLink } from '@corral/react/icons';
import { useCallback, useId, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import { previewDesktop } from '../desktop.tsx';
import { useServices } from '../services.tsx';

type CanvasDesktop = {
  openInteractiveCanvas?(id: string): Promise<{ inertFallback: boolean }>;
};
type State =
  | { kind: 'ready' }
  | { kind: 'opening' }
  | { kind: 'open'; id: string }
  | { kind: 'refused' };

export function InteractiveCanvasCard({
  html,
  desktop = previewDesktop ?? null,
}: {
  html: string;
  desktop?: CanvasDesktop | null;
}) {
  const t = useTranslations('InteractiveCanvas');
  const headingId = useId();
  const { workspaces } = useServices();
  const [state, setState] = useState<State>({ kind: 'ready' });
  const [failed, setFailed] = useState(false);
  const registered = useRef<string | null>(null);
  const alive = useRef(false);
  const client = useRef(workspaces);
  client.current = workspaces;
  const release = (id: string) => {
    if (registered.current === id) registered.current = null;
    return client.current?.releaseInteractiveCanvas(id).catch(() => undefined);
  };
  const owner = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    alive.current = true;
    return () => {
      alive.current = false;
      const id = registered.current;
      registered.current = null;
      if (id) void client.current?.releaseInteractiveCanvas(id).catch(() => undefined);
    };
  }, []);
  const canOpen = Boolean(workspaces && desktop?.openInteractiveCanvas);

  const open = async () => {
    if (!workspaces || !desktop?.openInteractiveCanvas) return;
    setFailed(false);
    setState({ kind: 'opening' });
    let id: string;
    try {
      id = (await workspaces.registerInteractiveCanvas({ html })).id;
    } catch {
      setFailed(true);
      setState({ kind: 'ready' });
      return;
    }
    registered.current = id;
    if (!alive.current) {
      await release(id);
      return;
    }
    const opened = await desktop.openInteractiveCanvas(id).catch(() => ({ inertFallback: true }));
    if (!opened.inertFallback && alive.current) {
      setState({ kind: 'open', id });
      return;
    }
    await release(id);
    setState({ kind: 'refused' });
  };
  const close = async (id: string) => {
    await release(id);
    setState({ kind: 'ready' });
  };

  const inert = !canOpen || state.kind === 'refused';
  return (
    <section
      ref={owner}
      aria-labelledby={headingId}
      data-testid="interactive-canvas"
      className="flex min-w-0 flex-col gap-2 fill-group p-3"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h3
          id={headingId}
          className="min-w-0 flex-1 text-subtitle"
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {t('banner')}
        </h3>
        <Badge
          size="compact"
          color="gray"
          data-provenance="generated_preview"
          className="border border-dashed border-border text-muted-foreground"
          style={{ backgroundColor: 'transparent', color: 'var(--muted-foreground)' }}
        >
          <span className="inline-flex items-center gap-1">
            <Bot aria-hidden className="size-3 shrink-0" />
            {t('badge')}
          </span>
        </Badge>
      </div>
      {inert ? (
        <Banner status="info" size="compact" role="note">
          <BannerTitle>{t('inertTitle')}</BannerTitle>
          <BannerDescription>{t(canOpen ? 'refused' : 'desktopOnly')}</BannerDescription>
        </Banner>
      ) : state.kind === 'open' ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <p role="status" className="min-w-0 flex-1 text-caption text-muted-foreground">
            {t('opened')}
          </p>
          <Button variant="tertiary" onClick={() => void close(state.id)}>
            {t('close')}
          </Button>
        </div>
      ) : (
        <div>
          <Button
            variant="secondary"
            leadingIcon={ExternalLink}
            disabled={state.kind === 'opening'}
            onClick={() => void open()}
          >
            {t(state.kind === 'opening' ? 'opening' : 'open')}
          </Button>
        </div>
      )}
      {failed ? (
        <p role="alert" className="text-caption text-destructive">
          {t('failed')}
        </p>
      ) : null}
      <details>
        <summary className="cursor-pointer text-caption text-muted-foreground">
          {t('source')}
        </summary>
        <pre className="mt-2 max-h-60 overflow-auto rounded-lg bg-muted p-2 font-mono text-caption whitespace-pre-wrap break-all">
          {html}
        </pre>
      </details>
    </section>
  );
}

export const renderCanvas = (html: string) => <InteractiveCanvasCard html={html} />;

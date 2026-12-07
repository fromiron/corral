import {
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@corral/react/components';
import { ChevronDown, FolderOpen } from '@corral/react/icons';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  EDITOR_NAMES,
  type EditorBridge,
  type EditorLaunchFailure,
  type EditorLaunchResult,
} from '../../../desktop/src/editor-bridge.ts';
import type { CopyIdentity } from './panel/tabs.ts';
import { useReading } from './reading.ts';

export function OpenInEditorControl({
  sessionId,
  copy,
}: {
  sessionId: string;
  copy: CopyIdentity | null;
}) {
  const bridge = typeof window === 'undefined' ? undefined : window.corralDesktop?.editors;
  if (!bridge || !copy) return null;
  return (
    <EditorActions
      key={`${sessionId}:${copy.bindingId}:${copy.generation}`}
      bridge={bridge}
      sessionId={sessionId}
      copy={copy}
    />
  );
}

function EditorActions({
  bridge,
  sessionId,
  copy: { bindingId, generation },
}: {
  bridge: EditorBridge;
  sessionId: string;
  copy: CopyIdentity;
}) {
  const t = useTranslations('Desktop.openInEditor');
  const [readVersion, setReadVersion] = useState(0);
  const choices = useReading('local-editors', String(readVersion), () => bridge.listEditors());
  const [failure, setFailure] = useState<EditorLaunchFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const preferred = choices.value?.editors.length
    ? (choices.value.preferredEditor ?? choices.value.editors[0])
    : undefined;
  const refresh = () => setReadVersion((version) => version + 1);
  async function act(operation: () => Promise<EditorLaunchResult>, afterSuccess?: () => void) {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await operation();
      if (!result.ok) setFailure(result.reason);
      else afterSuccess?.();
    } catch {
      setFailure('launch_failed');
    } finally {
      setBusy(false);
    }
  }
  const reveal = () => bridge.revealWorktree(sessionId, generation, bindingId);
  const reason = failure ?? (choices.state === 'failed' ? 'launch_failed' : null);
  return (
    <>
      <div className="flex shrink-0 items-center gap-px">
        <Button
          variant="secondary"
          size="compact"
          disabled={!choices.value}
          aria-disabled={busy || undefined}
          className="rounded-r-none focus-visible:z-10"
          onClick={() =>
            void act(
              preferred
                ? () => bridge.openWorktree(sessionId, preferred, generation, bindingId)
                : reveal,
            )
          }
        >
          {preferred ? t('open', { editor: EDITOR_NAMES[preferred] }) : t('reveal')}
        </Button>
        <Menu onOpenChange={(open) => open && refresh()}>
          <MenuTrigger
            render={
              <Button
                variant="secondary"
                size="icon-compact"
                aria-label={t('choose')}
                className="rounded-l-none focus-visible:z-10"
              />
            }
          >
            <ChevronDown />
          </MenuTrigger>
          <MenuPopup align="end">
            {choices.value?.editors.length ? (
              <>
                <MenuRadioGroup
                  value={choices.value.preferredEditor ?? ''}
                  onValueChange={(value) => {
                    const id = choices.value?.editors.find((item) => item === value);
                    if (id) void act(() => bridge.preferEditor(id), refresh);
                  }}
                >
                  {choices.value.editors.map((id) => (
                    <MenuRadioItem
                      key={id}
                      value={id}
                      label={EDITOR_NAMES[id]}
                      disabled={busy}
                      closeOnClick
                    >
                      {EDITOR_NAMES[id]}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
                <MenuSeparator />
              </>
            ) : null}
            <MenuItem
              icon={FolderOpen}
              label={t('reveal')}
              disabled={busy}
              onClick={() => void act(reveal)}
            >
              {t('reveal')}
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      <span role="status" className={reason ? 'max-w-56 text-caption text-destructive' : 'sr-only'}>
        {reason ? t(reason) : null}
      </span>
    </>
  );
}

import { Button, fontWeights } from '@corral/react/components';
import { useNavigate } from '@tanstack/react-router';
import { useTranslations } from 'use-intl';
import { useServices } from '../services.tsx';
import { useSettingsNavigation } from './navigation.ts';
import { useModelProfiles } from './useModels.ts';

export type ConnectionState = 'demo' | 'leaveDemo' | 'simulated' | 'connected' | 'noModel' | null;

export function useConnectionState(): ConnectionState {
  const { mode, live, leaveDemo } = useServices();
  const profiles = useModelProfiles();
  if (mode !== 'server') return leaveDemo ? 'leaveDemo' : 'demo';
  if (!live) return 'simulated';
  if (!profiles) return null;
  return profiles.some((profile) => profile.available) ? 'connected' : 'noModel';
}

export function ConnectionIndicator({ state }: { state: ConnectionState }) {
  const shell = useTranslations('Shell');
  const { leaveDemo } = useServices();
  const settings = useSettingsNavigation();
  const navigate = useNavigate();
  if (!state || state === 'connected') return null;
  const models = state === 'noModel';
  const actionable = models || state === 'leaveDemo';
  const word = (
    <span
      data-testid={actionable ? undefined : 'sidebar-connection'}
      className="shrink-0 whitespace-nowrap text-body text-muted-foreground"
      style={{ fontVariationSettings: fontWeights.normal }}
    >
      {shell(models ? 'stateNoModel' : state === 'simulated' ? 'stateSimulated' : 'stateDemo')}
    </span>
  );
  if (!actionable) return word;
  return (
    <Button
      data-testid="sidebar-connection"
      variant="ghost"
      size="compact"
      aria-label={shell(models ? 'openModelSettings' : 'leaveDemo')}
      className="shrink-0 px-1.5"
      onClick={models ? () => void navigate(settings.link('models')) : leaveDemo}
    >
      {word}
    </Button>
  );
}

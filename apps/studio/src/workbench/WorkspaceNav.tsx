import { Button, cn, fontWeights } from '@corral/react/components';
import {
  Activity,
  BookOpen,
  CircleDot,
  GitPullRequest,
  Inbox,
  type LucideIcon,
  MessagesSquare,
  Settings,
} from '@corral/react/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import type { ReactElement } from 'react';
import { useTranslations } from 'use-intl';
import { useSettingsNavigation } from './navigation.ts';

function Destination({
  icon: Icon,
  title,
  selected,
  link,
  onClick,
  count,
  description,
}: {
  icon: LucideIcon;
  title: string;
  selected?: boolean;
  link?: ReactElement;
  onClick?: () => void;
  count?: number;
  description?: string;
}) {
  return (
    <Button
      variant="ghost"
      render={link}
      aria-current={selected ? 'page' : undefined}
      aria-description={description}
      onClick={onClick}
      className={cn(
        'h-auto min-h-14 w-full min-w-0 flex-col gap-1 px-0.5 py-2',
        selected && 'bg-foreground/[0.08] text-foreground',
      )}
    >
      <Icon className="size-5" strokeWidth={selected ? 2 : 1.65} aria-hidden="true" />
      <span
        className="whitespace-normal text-center text-caption leading-tight"
        style={{ fontVariationSettings: selected ? fontWeights.semibold : fontWeights.normal }}
      >
        {title}
      </span>
      {count ? (
        <span
          data-count={count}
          aria-hidden="true"
          className="absolute -top-1 left-1/2 ml-1 min-w-4 rounded-lg bg-emphasis px-1 text-center text-caption leading-4 text-background tabular-nums"
        >
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </Button>
  );
}

export function WorkspaceNav({
  projectId,
  sessionId,
  path,
  waiting,
  mobile,
}: {
  projectId: string;
  sessionId?: string;
  path: string;
  waiting: number;
  mobile: boolean;
}) {
  const shell = useTranslations('Shell');
  const t = useTranslations('Desktop');
  const usage = useTranslations('Usage');
  const settings = useSettingsNavigation();
  const navigate = useNavigate();
  return (
    <nav
      aria-label={shell('navigation')}
      className={cn(
        'gap-1 p-1.5',
        mobile
          ? 'grid max-h-[45dvh] grid-cols-4 overflow-y-auto border-b border-border'
          : 'flex h-full w-20 shrink-0 flex-col overflow-y-auto border-r border-border/60 py-3',
      )}
    >
      <Destination
        title={shell('chats')}
        icon={MessagesSquare}
        selected={path.startsWith('/sessions/') || path.startsWith('/projects')}
        link={
          sessionId ? (
            <Link to="/sessions/$sessionId" params={{ sessionId }} />
          ) : (
            <Link to="/projects/$projectId" params={{ projectId }} />
          )
        }
      />
      <Destination
        title={shell('needsYou')}
        icon={Inbox}
        selected={path === '/inbox'}
        link={<Link to="/inbox" />}
        count={waiting}
        description={waiting ? shell('needsYouCount', { count: waiting }) : undefined}
      />
      <Destination
        title={shell('issues')}
        icon={CircleDot}
        selected={path === '/issues'}
        link={<Link to="/issues" />}
      />
      <Destination
        title={shell('pulls')}
        icon={GitPullRequest}
        selected={path === '/pulls'}
        link={<Link to="/pulls" />}
      />
      <Destination
        title={shell('library')}
        icon={BookOpen}
        selected={path === '/library' || path.startsWith('/library/')}
        link={<Link to="/library/teams" />}
      />
      {!mobile ? <div className="flex-1" /> : null}
      <Destination title={usage('heading')} icon={Activity} onClick={settings.showUsage} />
      <Destination
        title={t('settings')}
        icon={Settings}
        onClick={() => void navigate(settings.link('general'))}
      />
    </nav>
  );
}

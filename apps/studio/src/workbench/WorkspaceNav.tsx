import { Button, CorralSymbol, cn, fontWeights, LiveDot, Tooltip } from '@corral/react/components';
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
import { isValidElement, type ReactElement } from 'react';
import { useTranslations } from 'use-intl';
import { CHOSEN_BUTTON_ROW } from './chosenRow.ts';
import { useSettingsNavigation } from './navigation.ts';

interface ConversationActivity {
  running: boolean;
  unread: boolean;
}

function Destination({
  iconsOnly,
  icon: Icon,
  title,
  selected,
  link,
  onClick,
  count,
  description,
  activity,
}: {
  iconsOnly: boolean;
  icon: LucideIcon | ReactElement;
  title: string;
  selected?: boolean;
  link?: ReactElement;
  onClick?: () => void;
  count?: number;
  description?: string | undefined;
  activity?: ConversationActivity;
}) {
  const button = (
    <Button
      variant="ghost"
      render={link}
      aria-label={title}
      aria-current={selected ? 'page' : undefined}
      aria-description={description}
      onClick={onClick}
      className={cn(
        'h-auto w-full min-w-0',
        iconsOnly ? 'min-h-10 p-0' : 'min-h-14 flex-col gap-1 px-0.5 py-2',
        selected && CHOSEN_BUTTON_ROW,
      )}
    >
      {isValidElement(Icon) ? (
        Icon
      ) : (
        <Icon className="size-5" strokeWidth={selected ? 2 : 1.65} aria-hidden="true" />
      )}
      <span
        className={
          iconsOnly ? 'sr-only' : 'whitespace-normal text-center text-caption leading-tight'
        }
        style={{ fontVariationSettings: selected ? fontWeights.semibold : fontWeights.normal }}
      >
        {title}
      </span>
      {activity && (activity.running || activity.unread) && (
        <span
          aria-hidden="true"
          data-activity={activity.running ? 'live' : 'static'}
          className="absolute left-1/2 top-1.5 ml-1.5 flex"
        >
          <LiveDot live={activity.running} />
        </span>
      )}
      {count ? (
        <span
          data-count={count}
          aria-hidden="true"
          className={cn(
            'absolute min-w-4 rounded-lg bg-emphasis px-1 text-center text-background tabular-nums',
            iconsOnly
              ? '-top-2 right-0.5 text-micro'
              : '-top-1 left-1/2 ml-1 text-caption leading-4',
          )}
        >
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </Button>
  );
  if (!iconsOnly) return button;
  return (
    <Tooltip content={description ? `${title} · ${description}` : title} side="right">
      {button}
    </Tooltip>
  );
}

export function WorkspaceNav({
  projectId,
  sessionId,
  path,
  waiting,
  mobile,
  focusRegion,
  activity,
}: {
  projectId: string;
  sessionId?: string;
  path: string;
  waiting: number;
  mobile: boolean;
  focusRegion: boolean;
  activity: ConversationActivity;
}) {
  const iconsOnly = !mobile;
  const shell = useTranslations('Shell');
  const t = useTranslations('Desktop');
  const usage = useTranslations('Usage');
  const settings = useSettingsNavigation();
  const navigate = useNavigate();
  return (
    <nav
      aria-label={shell('navigation')}
      data-focus-region={focusRegion ? 'sidebar' : undefined}
      className={cn(
        'gap-1 overflow-y-auto',
        mobile
          ? 'grid max-h-[45dvh] grid-cols-4 border-b border-border p-1.5'
          : 'flex h-full w-13 shrink-0 scroll-py-1 flex-col px-1.5 py-3',
      )}
    >
      {!mobile && (
        <>
          <Destination
            iconsOnly
            title={shell('allProjects')}
            icon={<CorralSymbol className="size-6 text-foreground" />}
            selected={path === '/projects'}
            link={<Link to="/projects" activeOptions={{ exact: true }} />}
          />
          <div aria-hidden="true" className="mx-auto my-0.5 h-px w-5 shrink-0 bg-border/60" />
        </>
      )}
      <Destination
        iconsOnly={iconsOnly}
        title={shell('chats')}
        icon={MessagesSquare}
        activity={activity}
        description={
          activity.running
            ? shell(activity.unread ? 'chatsRunningUnread' : 'chatsRunning')
            : activity.unread
              ? shell('chatsUnread')
              : undefined
        }
        selected={path.startsWith('/sessions/') || path.startsWith('/projects/')}
        link={
          sessionId ? (
            <Link to="/sessions/$sessionId" params={{ sessionId }} />
          ) : (
            <Link to="/projects/$projectId" params={{ projectId }} />
          )
        }
      />
      <Destination
        iconsOnly={iconsOnly}
        title={shell('needsYou')}
        icon={Inbox}
        selected={path === '/inbox'}
        link={<Link to="/inbox" />}
        count={waiting}
        description={waiting ? shell('needsYouCount', { count: waiting }) : undefined}
      />
      <Destination
        iconsOnly={iconsOnly}
        title={shell('issues')}
        icon={CircleDot}
        selected={path === '/issues'}
        link={<Link to="/issues" />}
      />
      <Destination
        iconsOnly={iconsOnly}
        title={shell('pulls')}
        icon={GitPullRequest}
        selected={path === '/pulls'}
        link={<Link to="/pulls" />}
      />
      <Destination
        iconsOnly={iconsOnly}
        title={shell('library')}
        icon={BookOpen}
        selected={path === '/library' || path.startsWith('/library/')}
        link={<Link to="/library/playbooks" />}
      />
      {!mobile ? <div className="flex-1" /> : null}
      <Destination
        iconsOnly={iconsOnly}
        title={usage('heading')}
        icon={Activity}
        onClick={settings.showUsage}
      />
      <Destination
        iconsOnly={iconsOnly}
        title={t('settings')}
        icon={Settings}
        onClick={() => void navigate(settings.link('general'))}
      />
    </nav>
  );
}

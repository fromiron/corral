import {
  BotFace,
  Button,
  CorralSymbol,
  cn,
  LiveDot,
  SidebarFooter,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  Tooltip,
} from '@corral/react/components';
import {
  Activity,
  BookOpen,
  CircleDot,
  GitPullRequest,
  Inbox,
  type LucideIcon,
  MessagesSquare,
  Search,
  Settings,
  SquarePen,
} from '@corral/react/icons';
import { Link, useNavigate } from '@tanstack/react-router';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { openPalette } from '../commandRegistry.ts';
import { newConversationTarget } from '../compareEntry.ts';
import { shortcutLabel } from '../shortcuts.ts';
import { useAssistant, useWithAssistant } from './assistant.ts';
import { CHOSEN_BUTTON_ROW } from './chosenRow.ts';
import { useSettingsNavigation } from './navigation.ts';

interface ConversationActivity {
  running: boolean;
  unread: boolean;
}

const BADGE = 'flex items-center justify-center rounded-full bg-emphasis text-background';

interface Place {
  key: string;
  title: string;
  icon: LucideIcon;
  link: ReactElement;
  selected: boolean;
  count?: number;
  description?: string | undefined;
}

function usePlaces(path: string, waiting: number): Place[] {
  const shell = useTranslations('Shell');
  return [
    {
      key: 'inbox',
      title: shell('needsYou'),
      icon: Inbox,
      link: <Link to="/inbox" />,
      selected: path === '/inbox',
      count: waiting,
      description: waiting ? shell('needsYouCount', { count: waiting }) : undefined,
    },
    {
      key: 'issues',
      title: shell('issues'),
      icon: CircleDot,
      link: <Link to="/issues" />,
      selected: path === '/issues',
    },
    {
      key: 'pulls',
      title: shell('pulls'),
      icon: GitPullRequest,
      link: <Link to="/pulls" />,
      selected: path === '/pulls',
    },
    {
      key: 'library',
      title: shell('library'),
      icon: BookOpen,
      link: <Link to="/library/skills" />,
      selected: path === '/library' || path.startsWith('/library/'),
    },
  ];
}

function AssistantRowFace() {
  const { state, face } = useAssistant();
  return (
    <span aria-hidden="true" className="-mx-0.5 flex size-5 shrink-0 [--icon-size:1.25rem]">
      {state === 'loading' ? null : <BotFace face={face} size={20} />}
    </span>
  );
}

function useNewConversation(path: string, current: string) {
  const shell = useTranslations('Shell');
  const { projectId } = useSettingsNavigation();
  const project = path === '/compare' ? projectId : current;
  return {
    title: shell(project ? 'newConversation' : 'chooseConversationProject'),
    link: <Link {...newConversationTarget(project)} />,
    shortcut: shortcutLabel('session.new'),
  };
}

const shownCount = (count: number) => (count > 99 ? '99+' : count);

export function SidebarPlaces({
  path,
  current,
  waiting,
}: {
  path: string;
  current: string;
  waiting: number;
}) {
  const shell = useTranslations('Shell');
  const places = usePlaces(path, waiting);
  const create = useNewConversation(path, current);
  const assistant = useAssistant();
  const withAssistant = useWithAssistant();
  const newConversation = (
    <SidebarMenuButton icon={SquarePen} render={create.link}>
      {create.title}
    </SidebarMenuButton>
  );
  return (
    <nav aria-label={shell('navigation')} className="min-h-0 overflow-y-auto px-2 pb-1">
      <SidebarMenu>
        {assistant.client ? (
          <SidebarMenuItem>
            <SidebarMenuButton isActive={withAssistant} render={<Link to="/assistant" />}>
              <AssistantRowFace />
              {assistant.name}
            </SidebarMenuButton>
          </SidebarMenuItem>
        ) : null}
        <SidebarMenuItem>
          {create.shortcut ? (
            <Tooltip escapeThrough content={null} shortcut={create.shortcut}>
              {newConversation}
            </Tooltip>
          ) : (
            newConversation
          )}
        </SidebarMenuItem>
        {places.map((place) => (
          <SidebarMenuItem key={place.key}>
            <SidebarMenuButton
              icon={place.icon}
              isActive={place.selected}
              aria-description={place.description}
              render={place.link}
            >
              {place.title}
            </SidebarMenuButton>
            {place.count ? (
              <SidebarMenuBadge
                aria-hidden="true"
                data-count={place.count}
                className={cn(BADGE, 'h-4.5 min-w-4.5 text-background')}
              >
                {shownCount(place.count)}
              </SidebarMenuBadge>
            ) : null}
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </nav>
  );
}

export function SidebarFoot() {
  const t = useTranslations('Desktop');
  const usage = useTranslations('Usage');
  const settings = useSettingsNavigation();
  const navigate = useNavigate();
  return (
    <SidebarFooter className="flex-row items-center gap-1">
      <SidebarMenu className="min-w-0 flex-1">
        <SidebarMenuItem>
          <SidebarMenuButton
            icon={Settings}
            onClick={() => void navigate(settings.link('general'))}
          >
            {t('settings')}
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <Tooltip escapeThrough content={usage('heading')}>
        <Button
          variant="ghost"
          size="icon-compact"
          aria-label={usage('heading')}
          onClick={() => void navigate(settings.link('usage'))}
        >
          <Activity />
        </Button>
      </Tooltip>
    </SidebarFooter>
  );
}

function StripItem({
  title,
  icon: Icon,
  selected = false,
  link,
  onClick,
  description,
  shortcut,
  children,
  ...props
}: {
  title: string;
  icon: LucideIcon | ReactElement;
  selected?: boolean;
  link?: ReactElement;
  onClick?: (() => void) | undefined;
  description?: string | undefined;
  shortcut?: string | undefined;
  children?: ReactNode;
  'data-app-search'?: '';
}) {
  return (
    <Tooltip
      content={description ? `${title} · ${description}` : title}
      side="right"
      shortcut={shortcut}
    >
      <Button
        {...props}
        variant="ghost"
        render={link}
        aria-label={title}
        aria-current={selected ? 'page' : undefined}
        aria-description={description}
        onClick={onClick}
        className={cn('relative h-8 w-9 shrink-0 p-0', selected && CHOSEN_BUTTON_ROW)}
      >
        {isValidElement(Icon) ? (
          Icon
        ) : (
          <Icon className="size-4" strokeWidth={selected ? 2 : 1.5} aria-hidden="true" />
        )}
        {children}
      </Button>
    </Tooltip>
  );
}

export function SidebarStrip({
  path,
  current,
  recent,
  waiting,
  activity,
}: {
  path: string;
  current: string;
  recent?: string | undefined;
  waiting: number;
  activity: ConversationActivity;
}) {
  const shell = useTranslations('Shell');
  const palette = useTranslations('CommandPalette');
  const t = useTranslations('Desktop');
  const usage = useTranslations('Usage');
  const settings = useSettingsNavigation();
  const navigate = useNavigate();
  const places = usePlaces(path, waiting);
  const create = useNewConversation(path, current);
  const assistant = useAssistant();
  const withAssistant = useWithAssistant();
  return (
    <nav
      aria-label={shell('navigation')}
      data-focus-region="sidebar"
      className="absolute inset-y-0 left-0 z-10 flex w-13 flex-col items-center overflow-y-auto py-4 transition-opacity duration-(--duration-fast) starting:opacity-0 motion-reduce:transition-none"
    >
      <StripItem
        title={shell('allProjects')}
        icon={<CorralSymbol className="size-5 text-foreground" />}
        selected={path === '/projects'}
        link={<Link to="/projects" activeOptions={{ exact: true }} />}
      />
      <div aria-hidden="true" className="h-2 shrink-0" />
      <StripItem
        title={palette('button')}
        icon={Search}
        shortcut={shortcutLabel('palette')}
        onClick={() => openPalette()}
        data-app-search=""
      />
      <div aria-hidden="true" className="h-2 shrink-0" />
      {assistant.client ? (
        <StripItem
          title={assistant.name}
          icon={<AssistantRowFace />}
          selected={withAssistant}
          link={<Link to="/assistant" />}
        />
      ) : null}
      <StripItem
        title={create.title}
        icon={SquarePen}
        link={create.link}
        shortcut={create.shortcut}
      />
      {places.map(({ key, count, ...place }) => (
        <StripItem key={key} {...place}>
          {count ? (
            <span
              data-count={count}
              aria-hidden="true"
              className={cn(
                BADGE,
                'absolute -top-2 -right-1.5 h-4 min-w-4 px-1 text-micro tabular-nums',
              )}
            >
              {shownCount(count)}
            </span>
          ) : null}
        </StripItem>
      ))}
      <div aria-hidden="true" className="h-2 shrink-0" />
      <StripItem
        title={shell('chats')}
        icon={MessagesSquare}
        description={
          activity.running
            ? shell(activity.unread ? 'chatsRunningUnread' : 'chatsRunning')
            : activity.unread
              ? shell('chatsUnread')
              : undefined
        }
        selected={
          (path.startsWith('/sessions/') && !withAssistant) || path.startsWith('/projects/')
        }
        link={
          recent ? (
            <Link to="/sessions/$sessionId" params={{ sessionId: recent }} />
          ) : (
            <Link to="/projects/$projectId" params={{ projectId: current }} />
          )
        }
      >
        {activity.running || activity.unread ? (
          <span
            aria-hidden="true"
            data-activity={activity.running ? 'live' : 'static'}
            className="absolute -top-0.5 left-6 flex"
          >
            <LiveDot live={activity.running} />
          </span>
        ) : null}
      </StripItem>
      <div className="min-h-2 flex-1" />
      <StripItem
        title={usage('heading')}
        icon={Activity}
        onClick={() => void navigate(settings.link('usage'))}
      />
      <StripItem
        title={t('settings')}
        icon={Settings}
        onClick={() => void navigate(settings.link('general'))}
      />
    </nav>
  );
}

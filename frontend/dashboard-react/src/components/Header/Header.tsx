import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowUpRight,
  CheckSquare,
  Folder,
  Hash,
  MessageCircle,
  Search,
  Users,
  X,
  type LucideIcon
} from 'lucide-react';
import { getAvatarSource, useDashboard } from '../../context/DashboardContext';
import { normalizeConversation, useMessagesCall } from '../../context/MessagesCallContext';
import { api } from '../../services/api';
import type { Conversation, Project, ProjectMember, TaskItem, TaskPriority } from '../../types/dashboard';
import { createCx } from '../../utils/cx';
import { toLocalDateKey } from '../../utils/dateUtils';
import styles from './Header.module.css';

const cx = createCx(styles);

type SearchCategory = 'all' | 'tasks' | 'projects' | 'people' | 'channels' | 'groups';

interface SearchResultItem {
  key: string;
  title: string;
  detail: string;
  icon: LucideIcon;
  onSelect: () => void;
  actionLabel?: string;
  actionDisabled?: boolean;
  onAction?: () => void;
}

interface SearchResultSection {
  id: Exclude<SearchCategory, 'all'>;
  label: string;
  icon: LucideIcon;
  results: SearchResultItem[];
}

export const Header: React.FC = () => {
  const { conversations, selectConversation, joinConversation } = useMessagesCall();
  const {
    activeView,
    switchView,
    searchQuery,
    setSearchQuery,
    accessibleTasks,
    projects,
    activeProject,
    accessibleMembers,
    currentUser,
    unreadNotificationCount,
    isMobileSidebarOpen,
    setMobileSidebarOpen,
    setActiveModal,
    showDashboardToast,
    isDarkThemeActive,
    toggleDarkLightMode,
    signOutUser
  } = useDashboard();

  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchCategory, setSearchCategory] = useState<SearchCategory>('all');
  const [aiParsing, setAiParsing] = useState(false);
  const [joinableConversations, setJoinableConversations] = useState<Conversation[]>([]);
  const [searchingJoinableConversations, setSearchingJoinableConversations] = useState(false);
  const [joiningConversationId, setJoiningConversationId] = useState<string | null>(null);

  const profileWrapRef = useRef<HTMLDivElement>(null);
  const searchModalInputRef = useRef<HTMLInputElement>(null);

  const avatarSrc = getAvatarSource(currentUser);
  const breadcrumbLabel = activeView === 'Workspace' ? 'All Collaboration Tasks' : activeView;

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (profileWrapRef.current && !profileWrapRef.current.contains(target)) {
        setDropdownOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDropdownOpen(false);
        setSearchFocused(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!searchFocused) return;
    searchModalInputRef.current?.focus();
  }, [searchFocused]);

  const searchResults = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query || /^create task\b/i.test(query)) {
      return null;
    }
    const matchedTasks = accessibleTasks
      .filter((task) =>
        [task.title, task.project, task.description, task.tag, task.status, task.sprint]
          .filter(Boolean)
          .some((field) => String(field).toLowerCase().includes(query))
      )
      .slice(0, 5);
    const matchedProjects = projects
      .filter((project) =>
        [project.name, project.projectType, project.description]
          .filter(Boolean)
          .some((field) => String(field).toLowerCase().includes(query))
      )
      .slice(0, 5);
    const matchedMembers = accessibleMembers
      .filter((member) =>
        [member.name, member.email, member.role]
          .filter(Boolean)
          .some((field) => String(field).toLowerCase().includes(query))
      )
      .slice(0, 5);
    const matchedChannels = conversations
      .filter((conversation) => String(conversation.type).toLowerCase() === 'channel')
      .filter((conversation) => {
        const projectName = projects.find((project) => project.projectId === conversation.projectId)?.name;
        return [conversation.name, conversation.lastMessageText, projectName]
          .filter(Boolean)
          .some((field) => String(field).toLowerCase().includes(query));
      })
      .slice(0, 5);
    const matchedGroups = conversations
      .filter((conversation) => String(conversation.type).toLowerCase() === 'group')
      .filter((conversation) => {
        const projectName = projects.find((project) => project.projectId === conversation.projectId)?.name;
        return [conversation.name, conversation.lastMessageText, projectName]
          .filter(Boolean)
          .some((field) => String(field).toLowerCase().includes(query));
      })
      .slice(0, 5);

    return { matchedTasks, matchedProjects, matchedMembers, matchedChannels, matchedGroups };
  }, [searchQuery, accessibleTasks, projects, accessibleMembers, conversations]);

  useEffect(() => {
    const query = searchQuery.trim();
    if (!searchFocused || query.length < 2 || /^create task\b/i.test(query)) {
      setJoinableConversations([]);
      setSearchingJoinableConversations(false);
      return;
    }

    let cancelled = false;
    setJoinableConversations([]);
    setSearchingJoinableConversations(true);
    const timeoutId = window.setTimeout(async () => {
      try {
        const response = await api.get(
          `/messages/conversations/discover?q=${encodeURIComponent(query)}`
        );
        const rawConversations = response?.data?.conversations;
        if (!cancelled) {
          setJoinableConversations(
            Array.isArray(rawConversations) ? rawConversations.map(normalizeConversation) : []
          );
        }
      } catch {
        if (!cancelled) setJoinableConversations([]);
      } finally {
        if (!cancelled) setSearchingJoinableConversations(false);
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timeoutId);
    };
  }, [searchFocused, searchQuery]);

  const handleSelectTaskResult = (task: TaskItem) => {
    setSearchFocused(false);
    const targetView =
      task.project && projects.some((p) => p.name === task.project) ? task.project : 'My Tasks';
    switchView(targetView);
    window.setTimeout(() => {
      const card = document.querySelector<HTMLElement>(
        `.task-card[data-id="${String(task.id).replace(/"/g, '\\"')}"]`
      );
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.add('search-result-highlight');
        window.setTimeout(() => card.classList.remove('search-result-highlight'), 1800);
      }
    }, 80);
  };

  const handleSelectProjectResult = (project: Project) => {
    setSearchFocused(false);
    switchView(project.name);
  };

  const handleSelectMemberResult = (_member: ProjectMember) => {
    setSearchFocused(false);
    switchView('Admin Console');
  };

  const handleSelectConversationResult = (conversation: Conversation) => {
    setSearchFocused(false);
    switchView('Messages');
    selectConversation(conversation.id);
  };

  const handleJoinConversationResult = async (conversation: Conversation) => {
    if (joiningConversationId) return;
    setJoiningConversationId(conversation.id);
    const joined = await joinConversation(conversation.id);
    setJoiningConversationId(null);
    if (joined) {
      setSearchFocused(false);
      setSearchQuery('');
      switchView('Messages');
    }
  };

  const knownConversationIds = new Set(conversations.map((conversation) => conversation.id));
  const joinableChannels = joinableConversations.filter(
    (conversation) => conversation.type === 'channel' && !knownConversationIds.has(conversation.id)
  );
  const joinableGroups = joinableConversations.filter(
    (conversation) => conversation.type === 'group' && !knownConversationIds.has(conversation.id)
  );

  const searchSections: SearchResultSection[] = searchResults
    ? [
        {
          id: 'tasks',
          label: 'Tasks',
          icon: CheckSquare,
          results: searchResults.matchedTasks.map((task) => ({
            key: `task-${task.id}`,
            title: task.title || 'Untitled task',
            detail: `${task.project || 'Workspace'} · ${task.status || 'To do'}`,
            icon: CheckSquare,
            onSelect: () => handleSelectTaskResult(task)
          }))
        },
        {
          id: 'projects',
          label: 'Projects',
          icon: Folder,
          results: searchResults.matchedProjects.map((project) => ({
            key: `project-${project.projectId}`,
            title: project.name,
            detail: project.projectType || 'Project',
            icon: Folder,
            onSelect: () => handleSelectProjectResult(project)
          }))
        },
        {
          id: 'people',
          label: 'People',
          icon: Users,
          results: searchResults.matchedMembers.map((member) => ({
            key: `member-${member.email || member.uid || member.name}`,
            title: member.name || member.email || 'Member',
            detail: member.role || 'Collaborator',
            icon: Users,
            onSelect: () => handleSelectMemberResult(member)
          }))
        },
        {
          id: 'channels',
          label: 'Channels',
          icon: Hash,
          results: [
            ...searchResults.matchedChannels.map((conversation) => {
            const projectName = projects.find(
              (project) => project.projectId === conversation.projectId
            )?.name;
            return {
              key: `channel-${conversation.id}`,
              title: conversation.name || 'Untitled channel',
              detail: `${projectName || 'Workspace'} · Channel${conversation.lastMessageText ? ` · ${conversation.lastMessageText}` : ''}`,
              icon: Hash,
              onSelect: () => handleSelectConversationResult(conversation)
            };
            }),
            ...joinableChannels.map((conversation) => ({
              key: `join-channel-${conversation.id}`,
              title: conversation.name || 'Untitled channel',
              detail: `${conversation.projectName || projects.find((project) => project.projectId === conversation.projectId)?.name || 'Workspace'} · ${conversation.memberCount || 0} members · Channel`,
              icon: Hash,
              actionLabel: joiningConversationId === conversation.id ? 'Joining...' : 'Join',
              actionDisabled: joiningConversationId !== null,
              onSelect: () => { void handleJoinConversationResult(conversation); },
              onAction: () => { void handleJoinConversationResult(conversation); }
            }))
          ]
        },
        {
          id: 'groups',
          label: 'Groups',
          icon: MessageCircle,
          results: [
            ...searchResults.matchedGroups.map((conversation) => {
            const projectName = projects.find(
              (project) => project.projectId === conversation.projectId
            )?.name;
            return {
              key: `group-${conversation.id}`,
              title: conversation.name || 'Group chat',
              detail: `${projectName || 'Workspace'} · Group chat${conversation.lastMessageText ? ` · ${conversation.lastMessageText}` : ''}`,
              icon: MessageCircle,
              onSelect: () => handleSelectConversationResult(conversation)
            };
            }),
            ...joinableGroups.map((conversation) => ({
              key: `join-group-${conversation.id}`,
              title: conversation.name || 'Group chat',
              detail: `${conversation.projectName || projects.find((project) => project.projectId === conversation.projectId)?.name || 'Workspace'} · ${conversation.memberCount || 0} members · Group chat`,
              icon: MessageCircle,
              actionLabel: joiningConversationId === conversation.id ? 'Joining...' : 'Join',
              actionDisabled: joiningConversationId !== null,
              onSelect: () => { void handleJoinConversationResult(conversation); },
              onAction: () => { void handleJoinConversationResult(conversation); }
            }))
          ]
        }
      ]
    : [];
  const totalSearchResults = searchSections.reduce((total, section) => total + section.results.length, 0);
  const categoryItems: Array<{ id: SearchCategory; label: string; icon: LucideIcon; count: number }> = [
    { id: 'all', label: 'All results', icon: Search, count: totalSearchResults },
    ...searchSections.map((section) => ({
      id: section.id,
      label: section.label,
      icon: section.icon,
      count: section.results.length
    }))
  ];
  const visibleSearchSections = searchSections.filter(
    (section) => searchCategory === 'all' || section.id === searchCategory
  );
  const emptyCategoryLabel = searchCategory === 'all'
    ? 'No matching results'
    : `No ${categoryItems.find((item) => item.id === searchCategory)?.label.toLowerCase() || 'category'} matches`;

  const handleSearchKeyDown = async (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    const rawQuery = searchQuery.trim();
    if (!/^create task\b/i.test(rawQuery)) return;

    event.preventDefault();
    const promptText = rawQuery.replace(/^create task[:\s-]*/i, '').trim() || rawQuery;
    const targetProject =
      activeProject || projects.find((p) => (p.sprints || []).length > 0) || projects[0];
    if (!targetProject) {
      showDashboardToast('Create or join a project first before creating a task.', 'warning');
      return;
    }

    setAiParsing(true);
    try {
      const res = await api.post('/ai/parse-task', { promptText });
      const parsed = res?.parsed || {};
      const todayKey = toLocalDateKey();
      const rawDue =
        typeof parsed.dueDate === 'string' ? parsed.dueDate.slice(0, 10) : '';
      const validDue =
        /^\d{4}-\d{2}-\d{2}$/.test(rawDue) && rawDue >= todayKey ? rawDue : todayKey;
      const priorityValue = String(parsed.priority || 'medium').toLowerCase();
      const priority: TaskPriority =
        priorityValue === 'none' ||
        priorityValue === 'low' ||
        priorityValue === 'medium' ||
        priorityValue === 'high' ||
        priorityValue === 'urgent'
          ? priorityValue
          : 'medium';

      setActiveModal({
        type: 'createTask',
        projectId: targetProject.projectId,
        prefill: {
          title: typeof parsed.title === 'string' && parsed.title.trim() ? parsed.title.trim() : promptText,
          description:
            typeof parsed.description === 'string' ? parsed.description.trim() : '',
          priority,
          dueDate: validDue
        }
      });
      setSearchQuery('');
      setSearchFocused(false);
    } catch (error: any) {
      showDashboardToast(
        error?.message || 'Could not parse AI task command. Try again.',
        'error'
      );
    } finally {
      setAiParsing(false);
    }
  };

  return (
    <>
    <header className={cx('topbar')}>
      <button
        type="button"
        id="sidebar-menu-toggle"
        className={cx('sidebar-menu-toggle')}
        aria-label="Open navigation menu"
        aria-expanded={isMobileSidebarOpen}
        onClick={(e) => {
          e.stopPropagation();
          setMobileSidebarOpen((prev) => !prev);
        }}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <line x1="4" y1="7" x2="20" y2="7" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <line x1="4" y1="17" x2="20" y2="17" />
        </svg>
      </button>

      <div className={cx('breadcrumbs')}>
        <span>Workspace</span>
        <span>›</span>
        <strong id="breadcrumb-title">{breadcrumbLabel}</strong>
      </div>

      <button
        type="button"
        className={cx('mobile-search-trigger')}
        aria-label="Search workspace"
        onClick={() => {
          setSearchCategory('all');
          setSearchFocused(true);
        }}
      >
        <Search size={18} aria-hidden="true" />
      </button>

      <div className={cx('topbar-center')}>
        <label className={cx('search')}>
          <Search className={cx('search-icon')} size={16} aria-hidden="true" />
          <input
            id="search"
            type="search"
            placeholder='Search or type "create task: [request]"'
            autoComplete="off"
            disabled={aiParsing}
            value={aiParsing ? '🤖 Parsing AI task...' : searchQuery}
            aria-haspopup="dialog"
            aria-expanded={searchFocused}
            onFocus={() => {
              setSearchCategory('all');
              setSearchFocused(true);
            }}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchCategory('all');
              setSearchFocused(true);
            }}
            onKeyDown={handleSearchKeyDown}
          />
        </label>
      </div>

      <div className={cx('top-actions')}>
        <button
          id="topbar-notification-btn"
          className={`notification-btn ${cx('topbar-notification-btn')}${
            activeView === 'Notifications' ? ' active' : ''
          }`}
          type="button"
          aria-label="Notifications"
          title="Notifications"
          onClick={() => switchView('Notifications')}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
          <span
            id="topbar-notification-badge"
            className="notification-badge"
            hidden={unreadNotificationCount === 0}
          >
            {unreadNotificationCount}
          </span>
        </button>

        <div className={cx('profile-dropdown-wrap')} id="profile-dropdown-wrap" ref={profileWrapRef}>
          <div className={cx('topbar-profile-group')}>
            <button
              className={cx('topbar-avatar-btn')}
              id="signin-user-btn"
              type="button"
              title="Account Profile & Settings"
              aria-haspopup="menu"
              aria-expanded={dropdownOpen}
              onClick={(e) => {
                e.stopPropagation();
                setDropdownOpen((prev) => !prev);
              }}
            >
              {avatarSrc ? (
                <img
                  id="topbar-avatar-circle"
                  src={avatarSrc}
                  alt={currentUser.name || 'User'}
                  className={`${cx('topbar-avatar-circle')} avatar ${currentUser.tone || 'coral'}-bg`}
                  style={{ objectFit: 'cover' }}
                />
              ) : (
                <span
                  className={`${cx('topbar-avatar-circle')} ${currentUser.tone || 'coral'}-bg`}
                  id="topbar-avatar-circle"
                >
                  {currentUser.initials}
                </span>
              )}
            </button>
            <div className={cx('topbar-profile-copy')}>
              <strong id="topbar-user-name">{currentUser.name}</strong>
              <small id="topbar-user-role">{currentUser.role || 'Workspace Member'}</small>
            </div>
          </div>

          <div
            className={cx('profile-dropdown-menu')}
            id="profile-dropdown-menu"
            role="menu"
            hidden={!dropdownOpen}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={cx('profile-dropdown-header')}>
              {avatarSrc ? (
                <img
                  id="dropdown-avatar-circle"
                  src={avatarSrc}
                  alt={currentUser.name || 'User'}
                  className={`${cx('profile-dropdown-avatar')} avatar ${currentUser.tone || 'coral'}-bg`}
                  style={{ objectFit: 'cover' }}
                />
              ) : (
                <div
                  className={`${cx('profile-dropdown-avatar')} ${currentUser.tone || 'coral'}-bg`}
                  id="dropdown-avatar-circle"
                >
                  {currentUser.initials}
                </div>
              )}
              <div className={cx('profile-dropdown-info')}>
                <strong id="dropdown-user-name">{currentUser.name}</strong>
                <span id="dropdown-user-email" className={cx('dropdown-email')}>
                  {currentUser.email}
                </span>
                <span id="dropdown-user-role" className={cx('dropdown-role-badge')}>
                  Role: {currentUser.role || 'Workspace Admin'}
                </span>
              </div>
            </div>

            <div className={cx('profile-dropdown-divider')} />

            <div className={cx('profile-dropdown-actions')}>
              <button
                type="button"
                className={cx('dropdown-item')}
                id="dropdown-profile-settings"
                role="menuitem"
                onClick={() => {
                  setDropdownOpen(false);
                  switchView('Settings');
                }}
              >
                <span className={cx('dropdown-item-icon', 'dropdown-item-icon-large', 'dropdown-item-icon-settings')}>
                  <svg viewBox="0 0 56 56" aria-hidden="true">
                    <path
                      fill="currentColor"
                      d="M28 50.828c.61 0 1.172-.07 1.805-.117l1.36 2.578c.257.516.773.797 1.405.703c.586-.117 1.008-.539 1.078-1.172l.422-2.836c1.149-.304 2.297-.75 3.422-1.242l2.11 1.899c.445.422 1.007.515 1.593.187c.516-.281.727-.844.61-1.453l-.586-2.812a21.5 21.5 0 0 0 2.789-2.32l2.625 1.1c.586.235 1.125.118 1.57-.421c.399-.422.445-1.031.117-1.547l-1.523-2.437c.703-.985 1.266-2.04 1.805-3.165l2.86.141c.608.023 1.124-.305 1.335-.89c.187-.587 0-1.149-.492-1.524l-2.227-1.781c.305-1.125.54-2.344.633-3.61l2.719-.843c.586-.211.96-.657.96-1.29c0-.609-.374-1.054-.96-1.265l-2.72-.867c-.093-1.266-.327-2.438-.632-3.586l2.226-1.805c.493-.351.68-.89.493-1.476c-.211-.586-.727-.915-1.336-.891l-2.86.117c-.538-1.125-1.1-2.18-1.804-3.164l1.524-2.437c.327-.493.28-1.102-.118-1.524c-.445-.539-.984-.68-1.57-.422l-2.625 1.055a26 26 0 0 0-2.79-2.297l.587-2.789c.117-.633-.094-1.195-.61-1.477c-.586-.304-1.148-.257-1.593.211l-2.11 1.852a27 27 0 0 0-3.422-1.219l-.422-2.836c-.07-.61-.492-1.054-1.078-1.148c-.633-.094-1.148.164-1.406.68l-1.36 2.578c-.632-.047-1.195-.094-1.804-.094c-.633 0-1.195.047-1.852.094l-1.335-2.578c-.258-.516-.774-.774-1.43-.68c-.586.094-.985.539-1.078 1.148l-.399 2.813a28 28 0 0 0-3.422 1.242l-2.109-1.852c-.469-.468-1.031-.515-1.594-.21c-.515.28-.726.843-.61 1.476l.587 2.79a24 24 0 0 0-2.813 2.296l-2.601-1.055c-.586-.258-1.149-.117-1.594.422a1.235 1.235 0 0 0-.117 1.5L9.18 15.04c-.703.984-1.266 2.04-1.805 3.164l-2.883-.117c-.61-.023-1.125.305-1.312.89c-.188.587-.024 1.126.468 1.477l2.25 1.805c-.304 1.148-.562 2.32-.632 3.586l-2.72.867c-.608.187-.937.633-.937 1.266c0 .632.329 1.078.938 1.289l2.719.867c.07 1.242.328 2.46.633 3.586l-2.25 1.78c-.493.375-.657.938-.47 1.523c.188.586.704.914 1.313.891l2.883-.14c.54 1.124 1.102 2.18 1.781 3.163l-1.5 2.438c-.351.516-.304 1.125.094 1.547c.445.539 1.008.656 1.594.422l2.601-1.102c.868.867 1.829 1.64 2.813 2.32l-.586 2.813c-.117.61.094 1.172.61 1.453c.585.328 1.148.234 1.593-.187l2.086-1.899c1.125.492 2.273.938 3.445 1.242l.399 2.836c.093.633.492 1.055 1.078 1.172c.656.094 1.172-.187 1.43-.703l1.335-2.578c.633.047 1.22.117 1.852.117M33.883 26.5c-1.102-2.953-3.258-4.57-5.953-4.57c-.399 0-.867.047-1.617.21l-6.727-11.484C22.094 9.414 24.953 8.734 28 8.734c10.219 0 18.234 7.758 18.961 17.766ZM8.969 28c0-6.516 3.07-12.258 7.922-15.726l6.773 11.554c-1.266 1.313-1.851 2.742-1.851 4.266c0 1.476.562 2.836 1.851 4.195l-6.937 11.344C11.992 40.14 8.969 34.469 8.969 28m16.148.07c0-1.593 1.36-2.836 2.86-2.836c1.593 0 2.906 1.243 2.906 2.836c0 1.57-1.313 2.86-2.906 2.86c-1.5 0-2.86-1.29-2.86-2.86M28 47.266c-3.117 0-6.023-.727-8.578-1.992L26.312 34c.727.188 1.22.234 1.618.234c2.718 0 4.875-1.664 5.953-4.687H46.96c-.75 9.96-8.766 17.719-18.961 17.719"
                    />
                  </svg>
                </span>
                <span>Profile &amp; Workspace Settings</span>
              </button>
              <button
                type="button"
                className={cx('dropdown-item')}
                role="menuitem"
                onClick={() => {
                  toggleDarkLightMode();
                  setDropdownOpen(false);
                }}
              >
                <span className={cx('dropdown-item-icon', 'dropdown-item-icon-large')}>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <g
                      fill="none"
                      stroke="currentColor"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                    >
                      <circle cx="12" cy="12" r="4.48" />
                      <path
                        d="M12 4.72V2.7m5.15 4.15l1.42-1.42m.71 6.57h2.02m-4.15 5.15l1.42 1.42m-6.57.71v2.02m-5.15-4.15l-1.42 1.42M4.72 12H2.7m4.15-5.15L5.43 5.43"
                        opacity=".5"
                      />
                    </g>
                  </svg>
                </span>
                <span>{isDarkThemeActive ? 'Switch to Light Mode' : 'Switch to Dark Mode'}</span>
              </button>
            </div>

            <div className={cx('profile-dropdown-divider')} />

            <div className={cx('profile-dropdown-footer')}>
              <button
                type="button"
                className={cx('dropdown-item', 'logout')}
                id="dropdown-signout-btn"
                role="menuitem"
                onClick={async () => {
                  setDropdownOpen(false);
                  await signOutUser();
                }}
              >
                <span className={cx('dropdown-item-icon', 'dropdown-item-icon-large')}>
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path
                      fill="currentColor"
                      d="M11 3.5a.5.5 0 0 0-.576-.494l-7 1.07A.5.5 0 0 0 3 4.57v10.86a.5.5 0 0 0 .424.494l7 1.071a.5.5 0 0 0 .576-.494V10h5.172l-.997.874a.5.5 0 0 0 .658.752l1.996-1.75a.5.5 0 0 0 0-.752l-1.996-1.75a.499.499 0 1 0-.658.752l.997.874H11zm-2.5 7.75a.75.75 0 1 1 0-1.5a.75.75 0 0 1 0 1.5m4 4.75H12v-5h1v4.5a.5.5 0 0 1-.5.5M12 8V4h.5a.5.5 0 0 1 .5.5V8z"
                    />
                  </svg>
                </span>
                <span>Sign out</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </header>
      {searchFocused && createPortal(
        <div className={cx('search-dialog-backdrop')} onClick={() => setSearchFocused(false)}>
          <section
            className={cx('search-dialog')}
            role="dialog"
            aria-modal="true"
            aria-labelledby="workspace-search-title"
            onClick={(event) => event.stopPropagation()}
          >
            <header className={cx('search-dialog-header')}>
              <div className={cx('search-dialog-title')}>
                <span className={cx('search-dialog-eyebrow')}>WORKSPACE</span>
                <h2 id="workspace-search-title">{searchQuery.trim() ? 'Search results' : 'Search workspace'}</h2>
              </div>
              <button
                type="button"
                className={cx('search-dialog-close')}
                aria-label="Close search"
                onClick={() => setSearchFocused(false)}
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>

            <label className={cx('search-dialog-field')}>
              <Search size={19} aria-hidden="true" />
              <input
                ref={searchModalInputRef}
                type="search"
                aria-label="Search workspace"
                placeholder="Search tasks, projects, people, channels, groups..."
                autoComplete="off"
                value={searchQuery}
                onChange={(event) => {
                  setSearchQuery(event.target.value);
                  setSearchCategory('all');
                }}
                onKeyDown={handleSearchKeyDown}
              />
              {searchQuery && (
                <button
                  type="button"
                  className={cx('search-dialog-clear')}
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                >
                  <X size={15} aria-hidden="true" />
                </button>
              )}
            </label>

            <div className={cx('search-dialog-body')}>
              <nav className={cx('search-category-list')} aria-label="Search categories">
                {categoryItems.map((category) => {
                  const Icon = category.icon;
                  return (
                    <button
                      key={category.id}
                      type="button"
                      className={cx('search-category', searchCategory === category.id && 'active')}
                      aria-pressed={searchCategory === category.id}
                      onClick={() => setSearchCategory(category.id)}
                    >
                      <Icon size={16} aria-hidden="true" />
                      <span>{category.label}</span>
                      <small>{category.count}</small>
                    </button>
                  );
                })}
              </nav>

              <div className={cx('search-dialog-results')} aria-live="polite">
                {searchQuery.trim() && searchResults && totalSearchResults === 0 && !searchingJoinableConversations ? (
                  <div className={cx('search-dialog-empty')}>
                    <Search size={23} aria-hidden="true" />
                    <strong>No matching results</strong>
                    <span>Try a different name or keyword.</span>
                  </div>
                ) : !searchQuery.trim() ? (
                  <div className={cx('search-dialog-empty')}>
                    <Search size={23} aria-hidden="true" />
                    <strong>Search workspace</strong>
                    <span>Enter a name or keyword to see matching results.</span>
                  </div>
                ) : searchingJoinableConversations && totalSearchResults === 0 ? (
                  <div className={cx('search-dialog-empty')} role="status">
                    <Search size={23} aria-hidden="true" />
                    <strong>Searching channels and groups</strong>
                    <span>Looking across your project spaces.</span>
                  </div>
                ) : /^create task\b/i.test(searchQuery.trim()) ? (
                  <div className={cx('search-dialog-empty')}>
                    <CheckSquare size={23} aria-hidden="true" />
                    <strong>Task request ready</strong>
                    <span>Press Enter to continue.</span>
                  </div>
                ) : visibleSearchSections.every((section) => section.results.length === 0) ? (
                  <div className={cx('search-dialog-empty')}>
                    <Search size={23} aria-hidden="true" />
                    <strong>{emptyCategoryLabel}</strong>
                    <span>Try another category or keyword.</span>
                  </div>
                ) : (
                  visibleSearchSections.map((section) => section.results.length > 0 && (
                    <div key={section.id} className={cx('search-result-section')}>
                      <div className={cx('search-result-heading')}>
                        <span>{section.label}</span>
                        <small>{section.results.length} found</small>
                      </div>
                      {section.results.map((result) => {
                        const Icon = result.icon;
                        return (
                          <div
                            key={result.key}
                            className={cx('search-result-row')}
                          >
                            <button
                              type="button"
                              className={cx('search-result-main')}
                              onClick={result.onSelect}
                            >
                              <span className={cx('search-result-icon')}>
                                <Icon size={17} aria-hidden="true" />
                              </span>
                              <span className={cx('search-result-copy')}>
                                <strong>{result.title}</strong>
                                <small>{result.detail}</small>
                              </span>
                              {!result.actionLabel && <ArrowUpRight size={16} aria-hidden="true" />}
                            </button>
                            {result.actionLabel && (
                              <button
                                type="button"
                                className={cx('search-result-action')}
                                disabled={result.actionDisabled}
                                onClick={result.onAction}
                              >
                                {result.actionLabel}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))
                )}
              </div>
            </div>
            <footer className={cx('search-dialog-footer')}>
              <span>{searchQuery.trim() && !/^create task\b/i.test(searchQuery.trim()) ? `${totalSearchResults} results` : 'Workspace search'}</span>
              <span>{searchCategory === 'all' ? 'All categories' : categoryItems.find((item) => item.id === searchCategory)?.label}</span>
            </footer>
          </section>
        </div>,
        document.body
      )}
    </>
  );
};

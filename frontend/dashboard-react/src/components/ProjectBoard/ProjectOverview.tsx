import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  CheckCircle2,
  CircleAlert,
  ChevronLeft,
  ChevronRight,
  Clock3,
  FolderPlus,
  Check,
  CalendarClock,
  MessageSquareText,
  Send,
  LifeBuoy,
  Plus
} from 'lucide-react';
import type { Project, TaskItem } from '../../types/taskViewer';
import { api } from '../../services/api';
import { PersonAvatar } from './PersonAvatar';
import styles from './ProjectOverview.module.css';

export interface ProjectOverviewProps {
  project: Project;
  allProjects?: Project[];
  tasks: TaskItem[];
  allTasks?: TaskItem[];
  currentUserUid?: string;
  canViewTaskMetrics: boolean;
  onSelectProject?: (projectId: string) => void;
  onOpenProgressAside: (taskId: string | number) => void;
  onToggleTaskDone: (taskId: string | number) => void;
  onCreateSprint?: (projectId: string) => void;
  onInviteMembers?: (projectId: string) => void;
}

const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const RING_RADIUS = 38;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

type CollaborationAction = 'blocker' | 'help_request' | 'project_update' | 'date_change_request';

interface CollaborationUpdate {
  update_id: string;
  update_type: CollaborationAction;
  body: string;
  requested_due_date?: string | null;
  recipient_firebase_uid?: string | null;
  created_at: string;
  author_name: string;
  task_title?: string | null;
}

function formatActivityTime(raw?: string | null): string {
  if (!raw) return 'Recently';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return String(raw);
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit'
  }).format(parsed);
}

function getActivityDateKey(raw?: string | null): string | null {
  if (!raw) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(
    parsed.getDate()
  ).padStart(2, '0')}`;
}

function getLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

function getActivityIcon(status: string) {
  switch (status.toLowerCase()) {
    case 'done':
      return CheckCircle2;
    case 'in progress':
      return Clock3;
    case 'blocked':
      return CircleAlert;
    default:
      return FolderPlus;
  }
}

function getActivityTone(status: string): string {
  switch (status.toLowerCase()) {
    case 'done':
      return 'activity-tone-green';
    case 'in progress':
      return 'activity-tone-purple';
    case 'blocked':
      return 'activity-tone-amber';
    default:
      return 'activity-tone-blue';
  }
}

function summarizeProjectDescription(description?: string): string {
  const normalized = description?.replace(/\s+/g, ' ').trim();
  if (!normalized) return 'No project description provided yet.';

  const sentences = normalized.match(/[^.!?]+(?:[.!?]+|$)/g) || [normalized];
  const ranked = sentences
    .map((sentence, index) => {
      const text = sentence.trim();
      const goalMatches = text.match(
        /\b(goal|objective|aim|focus|by the end|deliver|outcome|enable|improve|reduce|provide)\b/gi
      );
      return { text, index, score: goalMatches?.length || 0 };
    })
    .filter(({ text }) => text.length > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);

  const summary = ranked.map(({ text }) => text).join(' ');
  if (summary.length <= 240) return summary;

  const shortened = summary.slice(0, 237);
  const lastSpace = shortened.lastIndexOf(' ');
  return `${shortened.slice(0, lastSpace > 0 ? lastSpace : shortened.length)}…`;
}

export const ProjectOverview: React.FC<ProjectOverviewProps> = ({
  project,
  allProjects,
  tasks,
  currentUserUid,
  canViewTaskMetrics,
  onOpenProgressAside,
  onToggleTaskDone,
  onCreateSprint,
  onInviteMembers
}) => {
  const [taskFilter, setTaskFilter] = useState<'all' | 'pending'>('all');
  const [timeframe, setTimeframe] = useState<'Weekly' | 'Monthly'>('Weekly');
  const [activityUserFilter, setActivityUserFilter] = useState('all');
  const [activityDateFilter, setActivityDateFilter] = useState<
    'today' | 'yesterday' | 'week' | 'all'
  >('today');
  const [showAllActivity, setShowAllActivity] = useState(false);
  const [spotlightOffset, setSpotlightOffset] = useState<number>(0);
  const [collaborationAction, setCollaborationAction] = useState<CollaborationAction | null>(null);
  const [collaborationTaskId, setCollaborationTaskId] = useState('');
  const [helpRecipientUid, setHelpRecipientUid] = useState('');
  const [collaborationBody, setCollaborationBody] = useState('');
  const [requestedDueDate, setRequestedDueDate] = useState('');
  const [collaborationUpdates, setCollaborationUpdates] = useState<CollaborationUpdate[]>([]);
  const [collaborationError, setCollaborationError] = useState('');
  const [collaborationSaving, setCollaborationSaving] = useState(false);

  const projectPool = allProjects && allProjects.length > 0 ? allProjects : [project];
  const collaborationTasks = useMemo(
    () =>
      tasks.filter((task) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          String(task.taskId || task.task_id || task.id)
        )
      ),
    [tasks]
  );
  const completedCount = tasks.filter((t) => t.status === 'Done').length;
  const projectProgress = tasks.length
    ? Math.round((completedCount / tasks.length) * 100)
    : 0;
  const visibleTasks = useMemo(() => {
    return tasks.filter((t) => (taskFilter === 'pending' ? t.status !== 'Done' : true));
  }, [tasks, taskFilter]);

  const deliverySummary = useMemo(() => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const blockers = tasks.filter((task) => (task.status || '').toLowerCase() === 'blocked').length;
    let overdue = 0;
    let dueSoon = 0;
    let nextDeadline: Date | null = null;
    let nextDeadlineTaskId: string | null = null;
    let nextDeadlineTaskTitle: string | null = null;

    tasks.forEach((task) => {
      if ((task.status || '').toLowerCase() === 'done') return;
      const raw = String(task.due_date || task.date || task.due || '').trim();
      if (!raw || raw === '—') return;
      const normalized = raw.toLowerCase();
      const parsed = normalized === 'today'
        ? today
        : normalized === 'tomorrow'
          ? new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)
          : new Date(raw.includes('T') ? raw : `${raw.slice(0, 10)}T12:00:00`);
      if (Number.isNaN(parsed.getTime())) return;
      const dueDate = new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
      if (dueDate < today) overdue += 1;
      else {
        dueSoon += 1;
        if (!nextDeadline || dueDate < nextDeadline) {
          nextDeadline = dueDate;
          nextDeadlineTaskId = String(task.taskId || task.task_id || task.id);
          nextDeadlineTaskTitle = task.title;
        }
      }
    });

    let health = 'On track';
    let detail = 'No immediate delivery risks';
    if (overdue > 0 || blockers > 0) {
      health = 'Needs attention';
      detail = `${overdue > 0 ? `${overdue} overdue` : ''}${overdue > 0 && blockers > 0 ? ' · ' : ''}${blockers > 0 ? `${blockers} blocked` : ''}`;
    } else if (dueSoon > 0) {
      health = 'On schedule';
      detail = `${dueSoon} upcoming deadline${dueSoon === 1 ? '' : 's'}`;
    }

    const deadline = nextDeadline as Date | null;
    return {
      health,
      detail,
      nextDeadlineTaskId,
      nextDeadlineTaskTitle,
      nextDeadline: deadline
        ? deadline.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
        : 'No deadline set'
    };
  }, [tasks]);

  useEffect(() => {
    let cancelled = false;
    api.get(`/projects/${encodeURIComponent(project.projectId)}/collaboration-updates`)
      .then((response) => {
        if (!cancelled) {
          const updates = response?.data?.updates;
          if (!Array.isArray(updates)) throw new Error('The server returned an invalid project updates response.');
          setCollaborationUpdates(updates);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setCollaborationError(error instanceof Error ? error.message : 'Project updates could not be loaded.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [project.projectId]);

  const submitCollaborationAction = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!collaborationAction || collaborationSaving) return;
    setCollaborationSaving(true);
    setCollaborationError('');
    try {
      const taskId = collaborationTaskId || undefined;
      const response = await api.post(
        `/projects/${encodeURIComponent(project.projectId)}/collaboration-updates`,
        {
          type: collaborationAction,
          body: collaborationBody.trim(),
          ...(taskId ? { taskId } : {}),
          ...(collaborationAction === 'help_request' && helpRecipientUid
            ? { recipientFirebaseUid: helpRecipientUid }
            : {}),
          ...(collaborationAction === 'date_change_request'
            ? { requestedDueDate }
            : {})
        }
      );
      const created = response?.data?.update as CollaborationUpdate | undefined;
      if (!created?.update_id) throw new Error('The server did not confirm the project update.');
      setCollaborationUpdates((current) => [created, ...current].slice(0, 10));
      setCollaborationAction(null);
      setCollaborationTaskId('');
      setHelpRecipientUid('');
      setCollaborationBody('');
      setRequestedDueDate('');
    } catch (error: unknown) {
      setCollaborationError(error instanceof Error ? error.message : 'Your project update could not be saved.');
    } finally {
      setCollaborationSaving(false);
    }
  };

  const openCollaborationAction = (action: CollaborationAction) => {
    setCollaborationAction(action);
    setCollaborationTaskId('');
    setHelpRecipientUid('');
    setCollaborationBody('');
    setRequestedDueDate('');
    setCollaborationError('');
  };

  const statusSummary = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const weekEnd = new Date(startOfToday);
    weekEnd.setDate(weekEnd.getDate() + 7);

    const done = tasks.filter((t) => (t.status || '').toLowerCase() === 'done').length;
    let dueThisWeek = 0;
    let overdue = 0;
    tasks.forEach((task) => {
      if ((task.status || '').toLowerCase() === 'done') return;
      const raw = (task.due || '').trim();
      if (!raw || raw === '—') return;
      let date = new Date(raw);
      if (Number.isNaN(date.getTime())) {
        const lowered = raw.toLowerCase();
        if (lowered === 'today') date = startOfToday;
        else if (lowered === 'tomorrow') {
          date = new Date(startOfToday);
          date.setDate(date.getDate() + 1);
        } else return;
      }
      if (date < startOfToday) overdue += 1;
      else if (date <= weekEnd) dueThisWeek += 1;
    });
    return { done, total: tasks.length, dueThisWeek, overdue };
  }, [tasks]);

  const spotlightProjects = useMemo(() => {
    const ordered = [
      project,
      ...projectPool.filter((p) => p.projectId !== project.projectId)
    ];
    if (ordered.length <= 1) return ordered;
    const start = spotlightOffset % ordered.length;
    return [ordered[start], ordered[(start + 1) % ordered.length]];
  }, [project, projectPool, spotlightOffset]);
  const detailsProject = spotlightProjects[0] || project;
  const showPreviousProject = () =>
    setSpotlightOffset((prev) =>
      prev === 0 ? Math.max(0, projectPool.length - 1) : prev - 1
    );
  const showNextProject = () => setSpotlightOffset((prev) => prev + 1);

  const activityItems = useMemo(() => {
    const now = new Date();
    const todayKey = getLocalDateKey(now);
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayKey = getLocalDateKey(yesterday);
    const weekStart = new Date(now);
    weekStart.setDate(weekStart.getDate() - 6);
    weekStart.setHours(0, 0, 0, 0);

    return tasks
      .map((task, index) => {
        const id = `act-${task.id}`;
        const rawTime = task.updatedAt || task.createdAt;
        const dateKey = getActivityDateKey(rawTime) || (index < 2 ? todayKey : yesterdayKey);
        const status = task.status || 'To do';
        const assigneeUid = String(task.assigneeFirebaseUid || task.assignee_firebase_uid || '');
        return {
          id,
          title: task.title,
          time: formatActivityTime(rawTime),
          detail: `${status}${task.sprint ? ` · ${task.sprint}` : ''}`,
          status,
          dateKey,
          assigneeUid,
          assigneeName: task.assigneeName || 'Unassigned',
          rawTime
        };
      })
      .filter((item) => {
        if (activityUserFilter !== 'all' && item.assigneeUid !== activityUserFilter) return false;
        if (activityDateFilter === 'today' && item.dateKey !== todayKey) return false;
        if (activityDateFilter === 'yesterday' && item.dateKey !== yesterdayKey) return false;
        if (activityDateFilter === 'week') {
          const date = item.rawTime ? new Date(item.rawTime) : new Date(`${item.dateKey}T12:00:00`);
          if (Number.isNaN(date.getTime()) || date < weekStart || date > now) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const timeA = a.rawTime ? new Date(a.rawTime).getTime() : 0;
        const timeB = b.rawTime ? new Date(b.rawTime).getTime() : 0;
        return timeB - timeA;
      });
  }, [tasks, activityUserFilter, activityDateFilter]);

  const activityUsers = useMemo(() => {
    const uniqueUsers = new Map<string, string>();
    tasks.forEach((task) => {
      const uid = String(task.assigneeFirebaseUid || task.assignee_firebase_uid || '');
      if (uid) uniqueUsers.set(uid, task.assigneeName || 'Project member');
    });
    return [...uniqueUsers.entries()];
  }, [tasks]);

  const visibleActivityItems = showAllActivity ? activityItems : activityItems.slice(0, 3);

  const chartData = useMemo(() => {
    const counts = [0, 0, 0, 0, 0, 0, 0];
    tasks.forEach((task, index) => {
      const raw = task.updatedAt || task.createdAt || task.due || task.date;
      let dayIdx = index % 7;
      if (raw) {
        const parsed = new Date(raw);
        if (!Number.isNaN(parsed.getTime())) {
          const jsDay = parsed.getDay();
          dayIdx = jsDay === 0 ? 6 : jsDay - 1;
        }
      }
      counts[dayIdx] += task.status === 'Done' ? 2 : task.status === 'In progress' ? 1.5 : 1;
    });
    const multiplier = timeframe === 'Monthly' ? 1.25 : 1;
    return DAY_LABELS.map((day, index) => ({
      day,
      val: Number(Math.min(8, counts[index] * multiplier).toFixed(1))
    }));
  }, [tasks, timeframe]);

  const sprintColumns = useMemo(() => {
    const buckets: Record<string, TaskItem[]> = {
      'To do': [],
      'In progress': [],
      Done: []
    };
    tasks.forEach((task) => {
      const status = (task.status || 'To do').toLowerCase();
      if (status === 'done') buckets.Done.push(task);
      else if (status === 'in progress') buckets['In progress'].push(task);
      else buckets['To do'].push(task);
    });
    return [
      { key: 'todo', label: 'To Do', dot: '#38a8e8', items: buckets['To do'] },
      { key: 'progress', label: 'In Progress', dot: '#9747f5', items: buckets['In progress'] },
      { key: 'done', label: 'Done', dot: '#4fc47a', items: buckets.Done }
    ];
  }, [tasks]);

  const findTaskAssignee = (task: TaskItem) => {
    const people = task.assignees || [];
    const assigneeUid = String(task.assigneeFirebaseUid || task.assignee_firebase_uid || '');
    const projectAssignee = project.acceptedMembers.find(
      (member) =>
        (member.firebaseUid || member.firebase_uid || member.uid) === assigneeUid
    ) || (
      assigneeUid && project.creatorFirebaseUid === assigneeUid
        ? {
            firebaseUid: project.creatorFirebaseUid,
            name: project.creatorName,
            email: project.creatorEmail,
            profileImage: project.creatorProfileImage
          }
        : undefined
    );
    return (
      people[0] ||
      projectAssignee ||
      (task.assigneeName
        ? {
            firebaseUid: assigneeUid || undefined,
            name: task.assigneeName,
            profileImage: task.assigneeProfileImage
          }
        : undefined)
    );
  };

  return (
    <div className={styles['overview-canvas']}>
      <div className={styles['overview-layout']}>
        <div className={styles['main-col']}>
          {/* Action bar */}
          <div className={styles['metrics-section']}>
            {(onInviteMembers || onCreateSprint) && (
              <div className={styles['metrics-actions']}>
                {onInviteMembers && (
                  <button
                    type="button"
                    className={styles['create-task-button']}
                    onClick={() => onInviteMembers(project.projectId)}
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="1em"
                      height="1em"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <path
                        fill="currentColor"
                        d="M17 9c0-1.381-.56-2.631-1.464-3.535C14.631 4.56 13.381 4 12 4s-2.631.56-3.536 1.465C7.56 6.369 7 7.619 7 9s.56 2.631 1.464 3.535C9.369 13.44 10.619 14 12 14s2.631-.56 3.536-1.465A4.98 4.98 0 0 0 17 9M6 19c0 1 2.25 2 6 2c3.518 0 6-1 6-2c0-2-2.354-4-6-4c-3.75 0-6 2-6 4"
                      />
                    </svg>
                    Invite Members
                  </button>
                )}
                {onInviteMembers && onCreateSprint && (
                  <span className={styles['metrics-action-divider']} aria-hidden="true">
                    |
                  </span>
                )}
                {onCreateSprint && (
                  <button
                    type="button"
                    className={styles['create-task-button']}
                    onClick={() => onCreateSprint(project.projectId)}
                  >
                    <Plus size={14} strokeWidth={2.5} />
                    Create Sprint
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Project status band */}
          <section className={styles['status-band']} aria-label="Project status summary">
              <div className={styles['status-ring-block']}>
                <div className={styles['ring-wrap']}>
                  <svg viewBox="0 0 88 88" width={88} height={88} aria-hidden="true">
                    <circle
                      cx={44}
                      cy={44}
                      r={RING_RADIUS}
                      fill="none"
                      stroke="#e2e8f0"
                      strokeWidth={7}
                    />
                    <circle
                      className={styles['ring-progress-stroke']}
                      cx={44}
                      cy={44}
                      r={RING_RADIUS}
                      fill="none"
                      stroke="#38bdf8"
                      strokeWidth={7}
                      strokeLinecap="round"
                      strokeDasharray={RING_CIRCUMFERENCE}
                      strokeDashoffset={RING_CIRCUMFERENCE * (1 - projectProgress / 100)}
                      transform="rotate(-90 44 44)"
                    />
                  </svg>
                  <div className={styles['ring-center']}>
                    <span className={styles['ring-percent']}>{projectProgress}%</span>
                    <span className={styles['ring-tasks']}>Complete</span>
                  </div>
                </div>
                <div className={styles['status-copy']}>
                  <span className={styles['status-copy-title']}>
                    {statusSummary.done} of {statusSummary.total} tasks completed
                  </span>
                  <span className={styles['status-copy-sub']}>
                    {project.sprints?.[0]?.name || 'No active sprint'}
                  </span>
                </div>
              </div>

              <div className={styles['delivery-summary']}>
                <div className={styles['delivery-health']}>
                  <span
                    className={`${styles['delivery-status-dot']} ${
                      deliverySummary.health === 'Needs attention' ? styles['delivery-status-risk'] : ''
                    }`}
                    aria-hidden="true"
                  />
                  <div>
                    <span className={styles['delivery-kicker']}>Delivery health</span>
                    <strong>{deliverySummary.health}</strong>
                  </div>
                </div>
                <div className={styles['delivery-details']}>
                  <div>
                    <CalendarClock size={14} strokeWidth={2.2} aria-hidden="true" />
                    <span>
                      <small>Next deadline</small>
                      {deliverySummary.nextDeadlineTaskId ? (
                        <button
                          type="button"
                          className={styles['delivery-deadline-link']}
                          onClick={() => onOpenProgressAside(deliverySummary.nextDeadlineTaskId!)}
                          aria-label={`Open next deadline task: ${deliverySummary.nextDeadlineTaskTitle}`}
                        >
                          {deliverySummary.nextDeadlineTaskTitle} · {deliverySummary.nextDeadline}
                        </button>
                      ) : (
                        <strong>{deliverySummary.nextDeadline}</strong>
                      )}
                    </span>
                  </div>
                  <div>
                    <CircleAlert size={14} strokeWidth={2.2} aria-hidden="true" />
                    <span>
                      <small>Attention</small>
                      <strong>{deliverySummary.detail}</strong>
                    </span>
                  </div>
                </div>
                <div className={styles['delivery-actions']} aria-label="Project collaboration actions">
                  <button type="button" onClick={() => openCollaborationAction('blocker')}>
                    <CircleAlert size={14} aria-hidden="true" />
                    Report a blocker
                  </button>
                  <button type="button" onClick={() => openCollaborationAction('help_request')}>
                    <LifeBuoy size={14} aria-hidden="true" />
                    Request help
                  </button>
                  <button type="button" onClick={() => openCollaborationAction('project_update')}>
                    <MessageSquareText size={14} aria-hidden="true" />
                    Post an update
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (deliverySummary.nextDeadlineTaskId) {
                        onOpenProgressAside(deliverySummary.nextDeadlineTaskId);
                      }
                    }}
                    disabled={!deliverySummary.nextDeadlineTaskId}
                  >
                    <CalendarClock size={14} aria-hidden="true" />
                    Open next deadline
                  </button>
                  <button type="button" onClick={() => openCollaborationAction('date_change_request')}>
                    <CalendarDays size={14} aria-hidden="true" />
                    Suggest date change
                  </button>
                </div>
                {collaborationUpdates.length > 0 && (
                  <div className={styles['delivery-updates']} aria-label="Recent team updates">
                    <span>Recent team updates</span>
                    {collaborationUpdates.slice(0, 2).map((update) => (
                      <p key={update.update_id}>
                        <strong>
                          {{
                            blocker: 'Blocker',
                            help_request: 'Help requested',
                            project_update: 'Update',
                            date_change_request: 'Date change suggested'
                          }[update.update_type]}
                        </strong>
                        {` · ${update.author_name}`}
                        {update.task_title ? ` · ${update.task_title}` : ''}
                        {` — ${update.body}`}
                        {update.requested_due_date
                          ? ` (suggested ${new Date(`${update.requested_due_date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })})`
                          : ''}
                      </p>
                    ))}
                  </div>
                )}
                {collaborationError && (
                  <p className={styles['delivery-error']} role="alert">{collaborationError}</p>
                )}
              </div>
          </section>

          {collaborationAction && (
            <div className={styles['collaboration-modal-backdrop']}>
              <form
                className={styles['collaboration-modal']}
                role="dialog"
                aria-modal="true"
                aria-labelledby="collaboration-modal-title"
                onSubmit={submitCollaborationAction}
              >
                <h2 id="collaboration-modal-title">
                  {{
                    blocker: 'Report a blocker',
                    help_request: 'Request help',
                    project_update: 'Post a project update',
                    date_change_request: 'Suggest a date change'
                  }[collaborationAction]}
                </h2>
                {collaborationAction !== 'project_update' && (
                  <label>
                    Related task
                    <select
                      value={collaborationTaskId}
                      required={collaborationAction === 'blocker' || collaborationAction === 'date_change_request'}
                      onChange={(event) => setCollaborationTaskId(event.target.value)}
                    >
                      <option value="">
                        {collaborationAction === 'help_request' ? 'Project-wide request' : 'Choose a task'}
                      </option>
                      {collaborationTasks.map((task) => (
                        <option
                          key={String(task.taskId || task.task_id || task.id)}
                          value={String(task.taskId || task.task_id || task.id)}
                        >
                          {task.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {collaborationAction === 'help_request' && (
                  <label>
                    Ask a specific teammate (optional)
                    <select
                      value={helpRecipientUid}
                      onChange={(event) => setHelpRecipientUid(event.target.value)}
                    >
                      <option value="">Share with the project team</option>
                      {[
                        {
                          firebaseUid: project.creatorFirebaseUid,
                          name: project.creatorName || 'Project owner'
                        },
                        ...project.acceptedMembers
                      ]
                        .filter((member) => {
                          const uid = String(member.firebaseUid || member.firebase_uid || member.uid || '');
                          return uid && uid !== currentUserUid;
                        })
                        .map((member, index) => {
                          const uid = String(member.firebaseUid || member.firebase_uid || member.uid);
                          return (
                            <option key={`${uid}-${index}`} value={uid}>
                              {member.name || member.email || 'Project member'}
                            </option>
                          );
                        })}
                    </select>
                  </label>
                )}
                {collaborationAction === 'date_change_request' && (
                  <label>
                    Proposed due date
                    <input
                      type="date"
                      required
                      value={requestedDueDate}
                      onChange={(event) => setRequestedDueDate(event.target.value)}
                    />
                  </label>
                )}
                <label>
                  {collaborationAction === 'blocker'
                    ? 'What is blocking progress?'
                    : collaborationAction === 'help_request'
                      ? 'What help do you need?'
                      : collaborationAction === 'date_change_request'
                        ? 'Why should the due date change?'
                        : 'Share an update with the project team'}
                  <textarea
                    required
                    maxLength={2000}
                    rows={4}
                    value={collaborationBody}
                    onChange={(event) => setCollaborationBody(event.target.value)}
                  />
                </label>
                {collaborationError && <p className={styles['delivery-error']} role="alert">{collaborationError}</p>}
                <div className={styles['collaboration-modal-actions']}>
                  <button
                    type="button"
                    disabled={collaborationSaving}
                    onClick={() => {
                      setCollaborationAction(null);
                      setCollaborationError('');
                      setCollaborationTaskId('');
                      setHelpRecipientUid('');
                      setCollaborationBody('');
                      setRequestedDueDate('');
                    }}
                  >
                    Cancel
                  </button>
                  <button type="submit" disabled={collaborationSaving}>
                    <Send size={14} aria-hidden="true" />
                    {collaborationSaving
                      ? 'Sending…'
                      : collaborationAction === 'help_request' && helpRecipientUid
                        ? 'Send request'
                        : 'Send to project team'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Full Project Descriptions + Assignees Card */}
          <section
            className={`${styles['details-strip-card']} ${styles['details-strip-overview']}`}
            aria-label="Project Descriptions and Assignees"
          >
            <div className={styles['details-strip-split']}>
              <div>
                <h3 className={styles['details-block-title']}>Project Descriptions</h3>
                <p className={styles['details-block-copy']}>
                  {project.description || 'No project description provided yet.'}
                </p>
              </div>
              <div className={styles['details-assignee-col']}>
                <div className={styles['details-project-overview']}>
                  <div className={`${styles['section-bar']} ${styles['details-overview-controls']}`}>
                    <div className={styles['carousel-controls']}>
                      <button
                        type="button"
                        className={styles['carousel-btn']}
                        aria-label="Previous project"
                        onClick={showPreviousProject}
                      >
                        <ChevronLeft size={15} />
                      </button>
                      <button
                        type="button"
                        className={styles['carousel-btn']}
                        aria-label="Next project"
                        onClick={showNextProject}
                      >
                        <ChevronRight size={15} />
                      </button>
                    </div>
                  </div>
                  <div className={styles['details-overview-content']}>
                    <div className={styles['spotlight-info']}>
                      <span className={styles['spotlight-kicker']}>
                        {detailsProject.sprints?.[0]?.name || 'Active Sprint'}
                      </span>
                      <h3 className={styles['spotlight-title']}>{detailsProject.name}</h3>
                      <p className={styles['spotlight-desc']}>
                        {summarizeProjectDescription(detailsProject.description)}
                      </p>
                      <span className={styles['team-label']}>Project Members</span>
                      <div className={styles['team-row']}>
                        <div className={styles['team-avatar-stack']}>
                          {detailsProject.acceptedMembers.slice(0, 4).map((member, idx) => (
                            <span
                              key={member.uid || member.email || idx}
                              className={styles['team-avatar-item']}
                            >
                              <PersonAvatar person={member} size={24} />
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Workspace: tasks (main) + progress & activity (sidebar) */}
          <div className={styles['workspace-grid']}>
            <div className={styles['workspace-main']}>
              {/* Recent Tasks Card */}
              <section
                className={`${styles['panel-card']} ${styles['recent-tasks-panel']}`}
                aria-label="Recent Tasks"
              >
                <div className={`${styles['panel-head']} ${styles['panel-card-header']}`}>
                  <h2 className={styles['section-heading']}>Recent Tasks</h2>
                  <div className={styles['mini-filter-group']}>
                    <button
                      type="button"
                      className={`${styles['mini-filter-btn']} ${
                        taskFilter === 'all' ? styles['is-active'] : ''
                      }`}
                      onClick={() => setTaskFilter('all')}
                    >
                      All ({tasks.length})
                    </button>
                    <button
                      type="button"
                      className={`${styles['mini-filter-btn']} ${
                        taskFilter === 'pending' ? styles['is-active'] : ''
                      }`}
                      onClick={() => setTaskFilter('pending')}
                    >
                      Pending
                    </button>
                  </div>
                </div>

                <div className={styles['recent-tasks-panel-body']}>
                  <div className={styles['recent-tasks-list']}>
                    {visibleTasks.length === 0 ? (
                      <div className={styles['empty-state-box']}>
                        {taskFilter === 'pending'
                          ? 'All tasks in this project are completed.'
                          : 'No tasks in this project yet.'}
                      </div>
                    ) : (
                      visibleTasks.map((task) => {
                        const isDone = task.status === 'Done';
                        const ActivityIcon = getActivityIcon(task.status);
                        const dueDate = task.due && task.due !== '—' ? task.due : 'Not scheduled';
                        const assignee = findTaskAssignee(task);

                        return (
                          <article
                            key={String(task.id)}
                            className={styles['recent-task-tile']}
                          >
                            <div className={styles['recent-task-timeline-marker']}>
                              <button
                                type="button"
                                className={`${styles['recent-task-status-icon']} ${
                                  styles[getActivityTone(task.status)]
                                }`}
                                aria-label={`Mark ${task.title} ${isDone ? 'not done' : 'done'}`}
                                onClick={() => onToggleTaskDone(task.id)}
                              >
                                {isDone ? <Check size={13} strokeWidth={2.5} /> : <ActivityIcon size={13} />}
                              </button>
                            </div>

                            <div
                              className={styles['recent-task-card']}
                              onClick={() => onOpenProgressAside(task.id)}
                            >
                              <div className={styles['recent-task-card-heading']}>
                                <div className={styles['recent-task-card-title-wrap']}>
                                  <button
                                    type="button"
                                    className={`${styles['recent-task-name']} ${
                                      isDone ? styles['is-done'] : ''
                                    }`}
                                    title={task.title}
                                  >
                                    {task.title}
                                  </button>
                                  <span
                                    className={`${styles['recent-task-status-pill']} ${
                                      styles[getActivityTone(task.status)]
                                    }`}
                                  >
                                    {task.status}
                                  </span>
                                  {task.priority && task.priority !== 'none' && (
                                    <span className={styles['recent-task-priority-pill']}>
                                      {task.priority}
                                    </span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  className={styles['recent-task-open-btn']}
                                >
                                  <span>Open</span>
                                  <ChevronRight size={12} />
                                </button>
                              </div>

                              {task.description?.trim() && (
                                <p className={styles['recent-task-description']}>
                                  {task.description.trim()}
                                </p>
                              )}

                              <div className={styles['recent-task-details']}>
                                <div className={styles['recent-task-detail']}>
                                  <span>Due date</span>
                                  <strong>{dueDate}</strong>
                                </div>
                                <div className={styles['recent-task-detail']}>
                                  <span>Sprint</span>
                                  <strong>{task.sprint || 'Unassigned'}</strong>
                                </div>
                                <div className={styles['recent-task-detail']}>
                                  <span>Assignee</span>
                                  <div className={styles['recent-task-assignee']}>
                                    {assignee ? (
                                      <>
                                        <PersonAvatar person={assignee} size={18} />
                                        <strong>{assignee.name || assignee.email || 'Member'}</strong>
                                      </>
                                    ) : (
                                      <strong>Unassigned</strong>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </div>
                          </article>
                        );
                      })
                    )}
                  </div>
                </div>
              </section>
            </div>

            <div className={styles['workspace-side']}>
              {/* Task Progress Card */}
              {canViewTaskMetrics && (
                <section
                  className={`${styles['panel-card']} ${styles['progress-panel']}`}
                  aria-label="Task Progress"
                >
                  <div className={`${styles['panel-head']} ${styles['panel-card-header']}`}>
                    <h2 className={styles['section-heading']}>Task Progress</h2>
                    <select
                      className={styles['select-pill']}
                      value={timeframe}
                      aria-label="Select progress timeframe"
                      onChange={(event) => setTimeframe(event.target.value as 'Weekly' | 'Monthly')}
                    >
                      <option value="Weekly">Weekly</option>
                      <option value="Monthly">Monthly</option>
                    </select>
                  </div>

                  <div className={styles['progress-panel-body']}>
                    <div className={styles['progress-completion']}>
                      <div className={styles['progress-completion-heading']}>
                        <span>Progress</span>
                        <strong>{projectProgress}%</strong>
                      </div>
                      <div
                        className={styles['progress-completion-track']}
                        role="progressbar"
                        aria-label="Overall project progress"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={projectProgress}
                      >
                        <span style={{ width: `${projectProgress}%` }} />
                        <i
                          aria-hidden="true"
                          style={{ left: `${projectProgress}%` }}
                        />
                      </div>
                    </div>

                    <div className={styles['chart-area']}>
                      <div className={styles['chart-y-axis']} aria-hidden="true">
                        <span>8</span>
                        <span>6</span>
                        <span>4</span>
                        <span>2</span>
                        <span>0</span>
                      </div>
                      <div className={styles['chart-bars-wrap']}>
                        <div className={styles['chart-grid-lines']} aria-hidden="true">
                          <span className={styles['chart-grid-line']} />
                          <span className={styles['chart-grid-line']} />
                          <span className={styles['chart-grid-line']} />
                          <span className={styles['chart-grid-line']} />
                          <span className={styles['chart-grid-line']} />
                        </div>
                        {chartData.map((bar) => (
                          <div key={bar.day} className={styles['chart-bar-col']}>
                            <span className={styles['chart-tooltip']}>{bar.val}h</span>
                            <div
                              className={styles['chart-bar']}
                              style={{ height: `${Math.min(100, (bar.val / 8) * 100)}%` }}
                            />
                            <span className={styles['chart-day-label']}>{bar.day}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>
              )}

              <aside
                className={`${styles['panel-card']} ${styles['right-col']}`}
                aria-label="Recent Activity"
              >
                <div className={styles['activity-header']}>
                  <h2 className={styles['section-heading']}>Recent Activity</h2>
                  <div className={styles['activity-controls']}>
                    <label className={styles['activity-filter']} aria-label="Filter by assignee">
                      <select
                        value={activityUserFilter}
                        onChange={(event) => setActivityUserFilter(event.target.value)}
                      >
                        <option value="all">All members</option>
                        {activityUsers.map(([uid, name]) => (
                          <option key={uid} value={uid}>{name}</option>
                        ))}
                      </select>
                    </label>
                    <label className={styles['activity-filter']} aria-label="Filter by date">
                      <CalendarDays size={12} aria-hidden="true" />
                      <select
                        value={activityDateFilter}
                        onChange={(event) =>
                          setActivityDateFilter(
                            event.target.value as 'today' | 'yesterday' | 'week' | 'all'
                          )
                        }
                      >
                        <option value="today">Today</option>
                        <option value="yesterday">Yesterday</option>
                        <option value="week">Last 7 days</option>
                        <option value="all">All time</option>
                      </select>
                    </label>
                  </div>
                </div>

                <div className={styles['activity-timeline']}>
                  <div className={styles['activity-group-label']}>
                    {activityDateFilter === 'today'
                      ? 'Today'
                      : activityDateFilter === 'yesterday'
                        ? 'Yesterday'
                        : activityDateFilter === 'week'
                          ? 'Last 7 days'
                          : 'All activity'}
                  </div>
                  {visibleActivityItems.length > 0 ? (
                    <div className={styles['activity-timeline-list']}>
                      {visibleActivityItems.map((item) => {
                        const ActivityIcon = getActivityIcon(item.status);
                        return (
                          <div key={item.id} className={styles['activity-timeline-item']}>
                            <span
                              className={`${styles['activity-timeline-icon']} ${
                                styles[getActivityTone(item.status)]
                              }`}
                              aria-hidden="true"
                            >
                              <ActivityIcon size={13} strokeWidth={2} />
                            </span>
                            <div className={styles['activity-timeline-content']}>
                              <span className={styles['activity-timeline-text']}>
                                {item.title}
                                <span> — {item.detail}</span>
                              </span>
                              <time>{item.time}</time>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className={styles['activity-empty']}>
                      No recent activity to display for this filter.
                    </div>
                  )}
                </div>

                {activityItems.length > 3 && (
                  <button
                    type="button"
                    className={styles['activity-view-all']}
                    onClick={() => setShowAllActivity((shown) => !shown)}
                  >
                    {showAllActivity ? 'Show Less' : 'View All'}
                  </button>
                )}
              </aside>
            </div>
          </div>

          {/* Sprint Summary board */}
          {canViewTaskMetrics && (
            <section className={styles['sprint-board-section']} aria-label="Sprint Summary">
              <div className={styles['section-bar']}>
                <h2 className={styles['section-heading']}>Sprint Summary</h2>
              </div>
              <div className={styles['sprint-board-grid']}>
                {sprintColumns.map((column) => (
                  <div key={column.key} className={styles['sprint-column']}>
                    <div className={styles['sprint-column-head']}>
                      <h3 className={styles['sprint-column-title']}>
                        <span
                          className={styles['sprint-column-dot']}
                          style={{ background: column.dot }}
                          aria-hidden="true"
                        />
                        {column.label}
                      </h3>
                      <span className={styles['sprint-column-count']}>
                        {column.items.length}
                      </span>
                    </div>
                    <div className={styles['sprint-task-list']}>
                      {column.items.length === 0 ? (
                        <div className={styles['sprint-empty']}>Nothing here right now</div>
                      ) : (
                        column.items.map((task) => {
                          const assignee = findTaskAssignee(task);
                          return (
                            <article
                              key={String(task.id)}
                              className={styles['sprint-task-item']}
                              onClick={() => onOpenProgressAside(task.id)}
                            >
                              <p className={styles['sprint-task-name']} title={task.title}>
                                {task.title}
                              </p>
                              <div className={styles['sprint-task-meta']}>
                                <span className={styles['sprint-task-sprint']}>
                                  {task.sprint || 'Unassigned'}
                                </span>
                                {assignee && (
                                  <div className={styles['sprint-task-avatars']}>
                                    <PersonAvatar person={assignee} size={20} />
                                  </div>
                                )}
                              </div>
                            </article>
                          );
                        })
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};

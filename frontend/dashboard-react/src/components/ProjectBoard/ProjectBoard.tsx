import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import collaborationBanner from '../../assets/collaboration-banner.png';
import {
  normalizeTaskRecord,
  useDashboard
} from '../../context/DashboardContext';
import { useMessagesCall } from '../../context/messagesCallShared';
import { api } from '../../services/api';
import type {
  MediaAttachment,
  Project,
  ProjectMember,
  TaskItem
} from '../../types/dashboard';
import type {
  BoardCardItem,
  BoardColumnStatus,
  TaskAttachment,
  TaskComment,
  TaskItem as ViewerTaskItem,
  TaskSubtask
} from '../../types/taskViewer';
import { ProjectOverview } from './ProjectOverview';
import { TaskDetails } from './TaskDetails';
import drawerStyles from './TaskDrawer.module.css';

type OverviewTask = TaskItem & { assignees: ProjectMember[] };

function getOverviewTask(task: TaskItem, project: Project): OverviewTask {
  const projectMembers: ProjectMember[] = [
    ...(project.creatorFirebaseUid
      ? [
          {
            firebaseUid: project.creatorFirebaseUid,
            name: project.creatorName,
            email: project.creatorEmail,
            profileImage: project.creatorProfileImage
          }
        ]
      : []),
    ...project.acceptedMembers
  ];
  const explicitTaskAssigneeUids = Array.isArray(task.assigneeFirebaseUids)
    ? task.assigneeFirebaseUids
    : Array.isArray(task.assignee_firebase_uids)
      ? task.assignee_firebase_uids
      : [];
  const legacyTaskAssigneeUid = task.assigneeFirebaseUid || task.assignee_firebase_uid;
  const taskAssigneeUids = explicitTaskAssigneeUids.length
    ? explicitTaskAssigneeUids
    : legacyTaskAssigneeUid
      ? [legacyTaskAssigneeUid]
      : (task.assignees || [])
          .map((member) => member.firebaseUid || member.firebase_uid || member.uid)
          .filter((uid): uid is string => Boolean(uid));
  const taskAssignee: ProjectMember[] = taskAssigneeUids.map((firebaseUid) => {
    const normalizedUid = firebaseUid.trim();
    const projectAssignee = projectMembers.find(
      (member) =>
        String(member.firebaseUid || member.firebase_uid || member.uid || '').trim() ===
        normalizedUid
    );
    const fetchedAssignee = task.assignees?.find(
      (member) =>
        String(member.firebaseUid || member.firebase_uid || member.uid || '').trim() ===
        normalizedUid
    );
    const fetchedName = String(fetchedAssignee?.name || '').trim();
    return {
      ...projectAssignee,
      ...fetchedAssignee,
      firebaseUid: normalizedUid,
      name:
        (fetchedName && fetchedName !== 'Team Member' ? fetchedName : '') ||
        (normalizedUid === String(task.assigneeFirebaseUid || task.assignee_firebase_uid || '').trim()
          ? task.assigneeName
          : '') ||
        projectAssignee?.name ||
        'Project member',
      profileImage:
        fetchedAssignee?.profileImage ||
        (normalizedUid === String(task.assigneeFirebaseUid || task.assignee_firebase_uid || '').trim()
          ? task.assigneeProfileImage
          : '') ||
        projectAssignee?.profileImage ||
        projectAssignee?.profile_image
    };
  });
  const namedAssigneesWithoutUid = (task.assignees || [])
    .filter(
      (member) =>
        !String(member.firebaseUid || member.firebase_uid || member.uid || '').trim() &&
        Boolean(String(member.name || member.email || '').trim())
    )
    .map((member) => ({
      ...member,
      name: String(member.name || member.email || '').trim(),
      profileImage: String(
        member.profileImage || member.profile_image || member.photoURL || member.avatar || ''
      )
    }));
  const hasExplicitAssignmentList =
    Array.isArray(task.assigneeFirebaseUids) ||
    Array.isArray(task.assignee_firebase_uids) ||
    Array.isArray(task.assignees);
  return {
    ...task,
    assignees: hasExplicitAssignmentList
      ? [...taskAssignee, ...namedAssigneesWithoutUid]
      : taskAssignee.length > 0
        ? [...taskAssignee, ...namedAssigneesWithoutUid]
        : []
  };
}

function toBoardStatus(status?: string): BoardColumnStatus {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'to do' || normalized === 'todo') return 'To do';
  if (normalized === 'in progress') return 'In Progress';
  if (normalized === 'done') return 'Done';
  if (normalized === 'backlog' || normalized === 'launched') return 'Backlog';
  return 'Pending';
}

function toBoardTaskStatus(task: TaskItem): BoardColumnStatus {
  const submissionStatus = String(
    task.taskSubmissionStatus || task.submission_status || ''
  )
    .trim()
    .toLowerCase();
  if (submissionStatus === 'pending review') return 'Pending';
  return toBoardStatus(task.status);
}

function toTaskStatus(status: BoardColumnStatus): TaskItem['status'] {
  if (status === 'In Progress') return 'In progress';
  if (status === 'Pending' || status === 'Backlog') return 'Backlog';
  return status;
}

function getTaskStatusProgress(status: TaskItem['status']): number {
  if (status === 'Done') return 100;
  if (status === 'In progress') return 50;
  return 0;
}

function toBoardPriority(priority?: string): TaskItem['priority'] {
  const normalized = String(priority || '').toLowerCase();
  if (
    normalized === 'none' ||
    normalized === 'low' ||
    normalized === 'medium' ||
    normalized === 'high' ||
    normalized === 'urgent'
  ) {
    return normalized;
  }
  return 'medium';
}

function toApiMediaAttachment(attachment: MediaAttachment): MediaAttachment {
  const { dataUrl, data_url, ...metadata } = attachment;
  return {
    ...metadata,
    data: attachment.data || dataUrl || data_url || ''
  };
}

function normalizeTaskComment(raw: Record<string, unknown>, idx: number): TaskComment {
  const id = String(raw.comment_id || raw.id || `comment-${idx}`);
  const authorName = String(
    raw.author_name || raw.authorName || raw.author || raw.author_email || 'Teammate'
  );
  const text = String(raw.body ?? raw.text ?? '');
  const createdAt = String(raw.created_at || raw.createdAt || '');
  return {
    id,
    commentId: raw.comment_id ? String(raw.comment_id) : id,
    author: authorName,
    authorName,
    author_name: authorName,
    authorEmail: raw.author_email ? String(raw.author_email) : undefined,
    authorUid: raw.author_firebase_uid ? String(raw.author_firebase_uid) : undefined,
    authorProfileImage: raw.author_profile_image ? String(raw.author_profile_image) : undefined,
    text,
    body: text,
    createdAt,
    created_at: createdAt,
    attachments: Array.isArray(raw.attachments) ? (raw.attachments as TaskComment['attachments']) : []
  };
}

export const ProjectBoard: React.FC = () => {
  const {
    activeProject,
    currentUser,
    firebaseUser,
    isCurrentUserProjectCreator,
    projects,
    loadProjectSprints,
    accessibleTasks,
    switchView,
    selectedTaskViewId,
    openFullTaskView,
    closeFullTaskView,
    selectedSprintView,
    moveTaskStatus,
    setActiveModal,
    setTasks,
    showDashboardToast
  } = useDashboard();
  const { createConversation } = useMessagesCall();

  const project = activeProject;
  const taskDrawerRef = useRef<HTMLElement | null>(null);
  const [sprintTasks, setSprintTasks] = useState<OverviewTask[]>([]);
  const [sprintTasksLoading, setSprintTasksLoading] = useState(false);
  const [sprintTasksError, setSprintTasksError] = useState('');
  const [sprintTasksRetryCount, setSprintTasksRetryCount] = useState(0);

  useEffect(() => {
    if (!project?.projectId) return;

    let cancelled = false;
    loadProjectSprints(project.projectId)
      .catch((error: unknown) => {
        if (cancelled) return;
        console.error('Unable to fetch project sprints for the project view:', error);
      });

    return () => {
      cancelled = true;
    };
  }, [project?.projectId, loadProjectSprints]);

  const tasks = useMemo(() => {
    if (!project) return [];
    return accessibleTasks
      .filter(
        (task) =>
          task.projectId === project.projectId ||
          task.project_id === project.projectId ||
          task.project === project.name
      )
      .map((task) => getOverviewTask(task, project));
  }, [accessibleTasks, project]);

  const allTasks = useMemo(
    () =>
      accessibleTasks.map((task) => {
        const taskProject = projects.find(
          (item) =>
            item.projectId === task.projectId ||
            item.projectId === task.project_id ||
            item.name === task.project
        );
        return taskProject ? getOverviewTask(task, taskProject) : { ...task, assignees: [] };
      }),
    [accessibleTasks, projects]
  );

  useEffect(() => {
    if (
      !project?.projectId ||
      !selectedSprintView ||
      selectedSprintView.projectId !== project.projectId
    ) {
      setSprintTasks([]);
      setSprintTasksLoading(false);
      setSprintTasksError('');
      return;
    }

    const selectedSprint = selectedSprintView.sprint;
    const selectedSprintId = String(selectedSprint.id || selectedSprint.sprintId || '');
    let cancelled = false;
    setSprintTasksLoading(true);
    setSprintTasksError('');

    if (!selectedSprintId) {
      setSprintTasks([]);
      setSprintTasksLoading(false);
      setSprintTasksError('This sprint does not have an ID, so its tasks cannot be loaded.');
      return;
    }

    api
      .get(
        `/projects/${encodeURIComponent(project.projectId)}/tasks?sprintId=${encodeURIComponent(selectedSprintId)}`
      )
      .then((response) => {
        if (cancelled) return;
        const rawTasks = response?.data?.tasks;
        if (!Array.isArray(rawTasks)) {
          throw new Error('The server returned an invalid project tasks response.');
        }
        const fetchedSprintTasks = rawTasks
          .map((task: TaskItem) => normalizeTaskRecord(task, project))
          .filter(
            (task: TaskItem) =>
              String(task.sprintId || task.sprint_id || '') === selectedSprintId
          );
        const loadedSprintTasks =
          fetchedSprintTasks.length > 0
            ? fetchedSprintTasks
            : tasks.filter(
                (task) =>
                  (task.projectId === project.projectId ||
                    task.project_id === project.projectId) &&
                  String(task.sprintId || task.sprint_id || '') === selectedSprintId
              );
        setSprintTasks(loadedSprintTasks.map((task) => getOverviewTask(task, project)));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message =
          error instanceof Error ? error.message : 'Sprint tasks could not be loaded.';
        console.error('Unable to fetch tasks for the selected sprint:', error);
        setSprintTasksError(message);
      })
      .finally(() => {
        if (!cancelled) setSprintTasksLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    project,
    tasks,
    selectedSprintView,
    accessibleTasks,
    sprintTasksRetryCount
  ]);

  const selectedTaskBase = useMemo(() => {
    if (selectedTaskViewId === null) return null;
    const target = String(selectedTaskViewId);
    return (
      tasks.find(
        (t) =>
          String(t.id) === target ||
          String(t.taskId || '') === target ||
          String(t.task_id || '') === target
      ) ||
      allTasks.find(
        (t) =>
          String(t.id) === target ||
          String(t.taskId || '') === target ||
          String(t.task_id || '') === target
      ) ||
      null
    );
  }, [selectedTaskViewId, tasks, allTasks]);

  const selectedTaskProject = useMemo(() => {
    if (!selectedTaskBase) return project || null;
    return (
      projects.find(
        (item) =>
          item.projectId === selectedTaskBase.projectId ||
          item.projectId === selectedTaskBase.project_id ||
          item.name === selectedTaskBase.project
      ) ||
      project ||
      null
    );
  }, [selectedTaskBase, projects, project]);

  const [fetchedTask, setFetchedTask] = useState<OverviewTask | null>(null);
  const [taskComments, setTaskComments] = useState<TaskComment[]>([]);
  const [taskLoading, setTaskLoading] = useState<boolean>(false);
  const [taskError, setTaskError] = useState<string>('');
  const [retryCounter, setRetryCounter] = useState<number>(0);
  const [subtasksByTask, setSubtasksByTask] = useState<Record<string, TaskSubtask[]>>({});

  const handleMoveBoardCard = useCallback(
    async (taskId: string | number, boardStatus: BoardColumnStatus) => {
      const nextStatus = toTaskStatus(boardStatus);
      const sprintTask = sprintTasks.find((item) => String(item.id) === String(taskId));
      const previousStatus = sprintTask?.status;

      if (sprintTask) {
        setSprintTasks((prev) =>
          prev.map((item) =>
            String(item.id) === String(taskId)
              ? {
                  ...item,
                  status: nextStatus,
                  done: nextStatus === 'Done',
                  progress: getTaskStatusProgress(nextStatus)
                }
              : item
          )
        );
      }

      const saved = await moveTaskStatus(taskId, nextStatus);
      if (!saved && sprintTask && previousStatus) {
        setSprintTasks((prev) =>
          prev.map((item) =>
            String(item.id) === String(taskId) && item.status === nextStatus
              ? {
                  ...item,
                  status: previousStatus,
                  done: previousStatus === 'Done',
                  progress: getTaskStatusProgress(previousStatus)
                }
              : item
          )
        );
      }
      return saved;
    },
    [moveTaskStatus, sprintTasks]
  );

  useEffect(() => {
    if (selectedTaskViewId === null) return;

    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    taskDrawerRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeFullTaskView();
        return;
      }
      if (event.key !== 'Tab') return;

      const focusableElements = taskDrawerRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      if (!focusableElements?.length) {
        event.preventDefault();
        taskDrawerRef.current?.focus();
        return;
      }

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];
      if (!firstElement || !lastElement) return;
      if (event.shiftKey && document.activeElement === firstElement) {
        event.preventDefault();
        lastElement.focus();
      } else if (!event.shiftKey && document.activeElement === lastElement) {
        event.preventDefault();
        firstElement.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus();
    };
  }, [selectedTaskViewId, closeFullTaskView]);

  const selectedTaskBaseId = selectedTaskBase?.taskId || selectedTaskBase?.task_id;
  const hasSelectedTaskBaseRef = useRef(Boolean(selectedTaskBase));
  useEffect(() => {
    hasSelectedTaskBaseRef.current = Boolean(selectedTaskBase);
  }, [selectedTaskBase]);

  useEffect(() => {
    if (selectedTaskViewId === null || !selectedTaskProject?.projectId) {
      setFetchedTask(null);
      setTaskComments([]);
      setTaskLoading(false);
      setTaskError('');
      return;
    }

    const projectId = selectedTaskProject.projectId;
    const taskId = String(
      selectedTaskBaseId || selectedTaskViewId
    );
    let cancelled = false;

    if (taskId.startsWith('sprint-')) {
      setFetchedTask(null);
      setTaskComments([]);
      setTaskLoading(false);
      setTaskError('');
      return;
    }

    setFetchedTask(null);
    setTaskLoading(!hasSelectedTaskBaseRef.current);
    setTaskError('');

    Promise.all([
      api.get(
        `/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}?metadataOnly=true`
      ),
      api.get(
        `/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/comments`
      )
    ])
      .then(([taskRes, commentsRes]) => {
        if (cancelled) return;
        const rawTask = taskRes?.data?.task;
        if (rawTask) {
          const normalized = normalizeTaskRecord(rawTask, selectedTaskProject);
          setFetchedTask(getOverviewTask(normalized, selectedTaskProject));
        }
        const rawComments = Array.isArray(commentsRes?.data?.comments)
          ? commentsRes.data.comments
          : [];
        setTaskComments(rawComments.map(normalizeTaskComment));
        setTaskError('');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message =
          err instanceof Error ? err.message : 'Unable to load task details right now.';
        setTaskError(message);
      })
      .finally(() => {
        if (!cancelled) setTaskLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedTaskViewId, selectedTaskProject, selectedTaskBaseId, retryCounter]);

  const activeViewerTask: ViewerTaskItem | null = useMemo(() => {
    const source =
      fetchedTask ||
      (selectedTaskBase && selectedTaskProject
        ? getOverviewTask(selectedTaskBase, selectedTaskProject)
        : selectedTaskBase);
    if (!source) return null;

    const projectTasks = selectedTaskProject
      ? allTasks.filter(
          (item) =>
            item.projectId === selectedTaskProject.projectId ||
            item.project_id === selectedTaskProject.projectId ||
            item.project === selectedTaskProject.name
        )
      : tasks;

    const todayKey = new Date().toISOString().slice(0, 10);
    const boardItems: BoardCardItem[] = projectTasks.map((item) => {
      const dueDateKey = item.date || item.due_date || undefined;
      return {
        id: String(item.taskId || item.id),
        title: item.title,
        description: item.description,
        category: item.category || item.tag,
        status: toBoardTaskStatus(item),
        assignees: item.assignees || [],
        assignedUserUids: item.assigneeFirebaseUids?.length
          ? item.assigneeFirebaseUids
          : item.assigneeFirebaseUid
            ? [item.assigneeFirebaseUid]
            : item.assignee_firebase_uid
              ? [item.assignee_firebase_uid]
              : [],
        startDate: item.startDate || item.start_date || undefined,
        due: item.due && item.due !== '—' ? item.due : undefined,
        dueDateKey: dueDateKey || undefined,
        priority: toBoardPriority(item.priority),
        progress: item.progress,
        overdue: Boolean(dueDateKey && dueDateKey < todayKey && item.status !== 'Done')
      };
    });

    const key = String(source.taskId || source.id);
    return {
      ...source,
      subtasks: subtasksByTask[key] || [],
      boardItems
    };
  }, [fetchedTask, selectedTaskBase, selectedTaskProject, allTasks, tasks, subtasksByTask]);

  const handleAddComment = useCallback(
    async (
      taskId: string | number,
      text: string,
      attachments: MediaAttachment[]
    ): Promise<boolean> => {
      if (!selectedTaskProject?.projectId) return false;
      const tid = String(selectedTaskBase?.taskId || selectedTaskBase?.task_id || taskId);
      try {
        const res = await api.post(
          `/projects/${encodeURIComponent(selectedTaskProject.projectId)}/tasks/${encodeURIComponent(tid)}/comments`,
          { text, attachments: attachments.map(toApiMediaAttachment) }
        );
        const created = res?.data?.comment;
        if (!created) {
          throw new Error('The server did not confirm the comment.');
        }
        setTaskComments((prev) => [...prev, normalizeTaskComment(created, prev.length)]);
        setTasks((prev) =>
          prev.map((item) =>
            item.projectId === selectedTaskProject.projectId &&
            (String(item.id) === String(taskId) || String(item.taskId || '') === tid)
              ? { ...item, comments: (item.comments || 0) + 1 }
              : item
          )
        );
        return true;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Unable to post comment.';
        showDashboardToast(message, 'error');
        return false;
      }
    },
    [selectedTaskProject, selectedTaskBase, setTasks, showDashboardToast]
  );

  const handleSubmitTask = useCallback(
    async (
      taskId: string | number,
      note: string,
      links: string[],
      attachments: MediaAttachment[]
    ): Promise<boolean> => {
      if (!selectedTaskProject?.projectId) return false;
      const tid = String(selectedTaskBase?.taskId || selectedTaskBase?.task_id || taskId);
      const attachmentPayload = attachments.map(toApiMediaAttachment);
      try {
        const response = await api.post(
          `/projects/${encodeURIComponent(selectedTaskProject.projectId)}/tasks/${encodeURIComponent(tid)}/submit-for-review`,
          {
            submissionNote: note,
            submissionLinks: links,
            submissionAttachments: attachmentPayload
          }
        );
        const savedTask = response?.data?.task;
        if (response?.success !== true || !savedTask) {
          throw new Error(response?.message || 'The server did not confirm the task submission.');
        }

        const submittedAt = savedTask.task_submitted_at || new Date().toISOString();
        const savedAttachments = Array.isArray(savedTask.task_submission_attachments)
          ? savedTask.task_submission_attachments
          : attachmentPayload;
        const submissionFields = {
          taskSubmissionStatus: savedTask.task_submission_status || 'Pending Review',
          task_submission_status: savedTask.task_submission_status || 'Pending Review',
          taskSubmissionNote: savedTask.task_submission_note ?? note,
          task_submission_note: savedTask.task_submission_note ?? note,
          taskSubmissionLinks: savedTask.task_submission_links || links,
          task_submission_links: savedTask.task_submission_links || links,
          taskSubmissionAttachments: savedAttachments,
          task_submission_attachments: savedAttachments,
          taskSubmittedAt: submittedAt,
          task_submitted_at: submittedAt
        };
        const source = fetchedTask || selectedTaskBase;
        if (source) {
          const normalized = normalizeTaskRecord(
            {
              ...source,
              ...savedTask,
              ...submissionFields,
              task_id: tid,
              taskId: tid,
              task_submitted_by_firebase_uid:
                savedTask.task_submitted_by_firebase_uid || firebaseUser?.uid
            },
            selectedTaskProject
          );
          setFetchedTask(getOverviewTask(normalized, selectedTaskProject));
        }
        setTasks((prev) =>
          prev.map((item) =>
            item.projectId === selectedTaskProject.projectId &&
            (String(item.id) === tid || String(item.taskId || '') === tid)
              ? { ...item, ...submissionFields }
              : item
          )
        );
        showDashboardToast(
          response.notificationWarning || 'Task submitted for review.',
          response.notificationWarning ? 'error' : 'success'
        );
        return true;
      } catch (error: unknown) {
        showDashboardToast(
          error instanceof Error ? error.message : 'The task could not be submitted for review.',
          'error'
        );
        return false;
      }
    },
    [
      selectedTaskProject,
      selectedTaskBase,
      fetchedTask,
      firebaseUser?.uid,
      setTasks,
      showDashboardToast
    ]
  );

  const handleReviewTask = useCallback(
    async (
      taskId: string | number,
      decision: 'accept' | 'request_changes',
      comment: string
    ): Promise<boolean> => {
      if (!selectedTaskProject?.projectId) return false;
      const tid = String(selectedTaskBase?.taskId || selectedTaskBase?.task_id || taskId);
      try {
        const response = await api.post(
          `/projects/${encodeURIComponent(selectedTaskProject.projectId)}/tasks/${encodeURIComponent(tid)}/review-submission`,
          { decision, comment }
        );
        const reviewedTask = response?.data?.task;
        if (response?.success !== true || !reviewedTask) {
          throw new Error(response?.message || 'The server did not confirm the task review.');
        }
        const nextTaskStatus: TaskItem['status'] =
          reviewedTask.status ||
          (decision === 'accept' ? 'Done' : selectedTaskBase?.status || 'In progress');
        const source = fetchedTask || selectedTaskBase;
        if (source) {
          const normalized = normalizeTaskRecord(
            { ...source, ...reviewedTask, status: nextTaskStatus, task_id: tid, taskId: tid },
            selectedTaskProject
          );
          setFetchedTask(getOverviewTask(normalized, selectedTaskProject));
        }
        const reviewFields = {
          status: nextTaskStatus,
          done: nextTaskStatus === 'Done',
          progress: getTaskStatusProgress(nextTaskStatus),
          taskSubmissionStatus:
            reviewedTask.task_submission_status ||
            (decision === 'accept' ? 'Completed' : 'Changes Requested'),
          task_submission_status:
            reviewedTask.task_submission_status ||
            (decision === 'accept' ? 'Completed' : 'Changes Requested'),
          taskReviewComment: reviewedTask.task_review_comment || '',
          task_review_comment: reviewedTask.task_review_comment || '',
          taskReviewedAt: reviewedTask.task_reviewed_at || null,
          task_reviewed_at: reviewedTask.task_reviewed_at || null
        };
        setTasks((prev) =>
          prev.map((item) =>
            item.projectId === selectedTaskProject.projectId &&
            (String(item.id) === tid || String(item.taskId || '') === tid)
              ? { ...item, ...reviewFields }
              : item
          )
        );
        showDashboardToast(
          response.notificationWarning ||
            (decision === 'accept' ? 'Task submission accepted.' : 'Changes requested.'),
          response.notificationWarning ? 'error' : 'success'
        );
        return true;
      } catch (error: unknown) {
        showDashboardToast(
          error instanceof Error ? error.message : 'The task review could not be saved.',
          'error'
        );
        return false;
      }
    },
    [
      selectedTaskProject,
      selectedTaskBase,
      fetchedTask,
      setTasks,
      showDashboardToast
    ]
  );

  const handleToggleSubtask = useCallback(
    (taskId: string | number, subtaskId: string) => {
      const key = String(selectedTaskBase?.taskId || taskId);
      setSubtasksByTask((prev) => {
        const existing = prev[key] || [];
        return {
          ...prev,
          [key]: existing.map((sub) =>
            sub.id === subtaskId ? { ...sub, done: !sub.done } : sub
          )
        };
      });
    },
    [selectedTaskBase]
  );

  const handleUploadAttachment = useCallback(
    async (
      taskId: string | number,
      uploaded: TaskAttachment[],
      projectId = selectedTaskProject?.projectId,
      sprintId?: string
    ) => {
      if (!projectId) {
        throw new Error('This task is not linked to a project.');
      }
      const filePayload = uploaded.map((file) => ({
        fileName: String(file.fileName || file.name || ''),
        mediaType: String(file.mediaType || file.mimeType || file.type || ''),
        size: Number(file.size || 0),
        data: String(file.data || '')
      }));
      try {
        const response = await api.post(
          sprintId
            ? `/projects/${encodeURIComponent(projectId)}/sprints/${encodeURIComponent(sprintId)}/attachments`
            : `/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(String(taskId))}/attachments`,
          { attachments: filePayload }
        );
        if (response?.success !== true || !Array.isArray(response?.data?.attachments)) {
          throw new Error(response?.message || 'The server did not confirm the uploaded files.');
        }
        const savedAttachments: TaskAttachment[] = response.data.attachments.map(
          (file: Record<string, unknown>) => ({
            id: String(file.id || ''),
            fileName: String(file.fileName || file.name || 'Attachment'),
            name: String(file.name || file.fileName || 'Attachment'),
            mediaType: String(file.mediaType || file.mimeType || ''),
            mimeType: String(file.mimeType || file.mediaType || ''),
            size:
              typeof file.size === 'number' || typeof file.size === 'string'
                ? file.size
                : undefined,
            uploadedBy: typeof file.uploadedBy === 'string' ? file.uploadedBy : undefined,
            uploadedByFirebaseUid:
              typeof file.uploadedByFirebaseUid === 'string'
                ? file.uploadedByFirebaseUid
                : undefined,
            uploadedAt: typeof file.uploadedAt === 'string' ? file.uploadedAt : undefined,
            attachmentIndex: Number(file.attachment_index),
            attachmentSource: sprintId ? 'sprint' as const : 'description' as const,
            ...(sprintId ? { sprintId } : {})
          })
        );
        showDashboardToast(
          `${savedAttachments.length} file${savedAttachments.length === 1 ? '' : 's'} uploaded.`,
          'success'
        );
        return savedAttachments;
      } catch (error) {
        showDashboardToast(
          error instanceof Error ? error.message : 'The task files could not be uploaded.',
          'error'
        );
        throw error;
      }
    },
    [selectedTaskProject?.projectId, showDashboardToast]
  );

  const isSelectedTaskProjectOwner =
    selectedTaskProject?.creatorFirebaseUid ===
    (firebaseUser?.uid || currentUser.firebaseUid || currentUser.uid);

  const taskDrawer = project && selectedTaskViewId !== null ? (
    <div
      className={drawerStyles.overlay}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeFullTaskView();
      }}
    >
      <aside
        ref={taskDrawerRef}
        className={drawerStyles.panel}
        role="dialog"
        aria-modal="true"
        aria-label="Task details"
        tabIndex={-1}
      >
        <header className={drawerStyles.header}>
          <img
            className={drawerStyles['header-banner']}
            src={collaborationBanner}
            alt="Collaboration: teamwork, support, partnership, creativity, solution, trust, communication, and success."
          />
          <button
            type="button"
            className={drawerStyles['close-button']}
            aria-label="Close task details"
            onClick={closeFullTaskView}
          >
            <X size={17} />
          </button>
        </header>
        <div className={drawerStyles.content}>
          <TaskDetails
            task={activeViewerTask}
            project={selectedTaskProject}
            comments={taskComments}
            loading={taskLoading}
            error={taskError}
            onRetry={() => setRetryCounter((n) => n + 1)}
            asideMode
            isProjectOwner={isSelectedTaskProjectOwner}
            currentUserUid={
              firebaseUser?.uid || currentUser.firebaseUid || currentUser.uid
            }
            currentUserEmail={firebaseUser?.email || currentUser.email}
            onSubmitTask={handleSubmitTask}
            onReviewTask={handleReviewTask}
            onMoveBoardCard={handleMoveBoardCard}
            onAddTask={
              isSelectedTaskProjectOwner
                ? () => {
                    setActiveModal({
                      type: 'createTask',
                      projectId: selectedTaskProject?.projectId || project.projectId
                    });
                  }
                : undefined
            }
            onAssignTeamMember={
              isSelectedTaskProjectOwner
                ? () => {
                    const sprintId = activeViewerTask?.sprintId || activeViewerTask?.sprint_id;
                    if (!selectedTaskProject?.projectId || !sprintId) {
                      showDashboardToast('This task is not linked to a sprint.', 'error');
                      return;
                    }
                    setActiveModal({
                      type: 'assignSprintTask',
                      projectId: selectedTaskProject.projectId,
                      sprintId: String(sprintId)
                    });
                  }
                : undefined
            }
            onAddComment={handleAddComment}
            onToggleSubtask={handleToggleSubtask}
            onUploadAttachment={
              isSelectedTaskProjectOwner ? handleUploadAttachment : undefined
            }
          />
        </div>
      </aside>
    </div>
  ) : null;

  if (selectedSprintView && selectedSprintView.projectId === project?.projectId && project) {
    const sprint = selectedSprintView.sprint;
    const sprintId = sprint.id || sprint.sprintId || '';
    const sprintEndDate =
      sprint.dueDate || sprint.due_date || sprint.endDate || sprint.end_date || null;
    const status = ['Backlog', 'To do', 'In progress', 'Blocked', 'Done'].includes(
      sprint.status || ''
    )
      ? (sprint.status as TaskItem['status'])
      : 'To do';
    const sprintTask: ViewerTaskItem = {
      id: `sprint-${sprint.id || sprint.sprintId || sprint.name}`,
      projectId: project.projectId,
      project_id: project.projectId,
      project: project.name,
      sprintId: String(sprintId),
      sprint_id: String(sprintId),
      title: sprint.name,
      description: sprint.description || '',
      tag: 'Sprint',
      category: 'Sprint',
      tags: [],
      due: sprintEndDate ? String(sprintEndDate) : '—',
      date: sprintEndDate ? String(sprintEndDate) : null,
      startDate: sprint.startDate || sprint.start_date || null,
      status,
      priority: 'medium',
      progress: 0,
      sprint: sprint.name,
      subtasks: sprintTasks.map((task) => ({
        id: String(task.id),
        title: task.title,
        done: task.status === 'Done',
        due: task.due,
        assignees: task.assignees || task.sprintMembers || []
      })),
      boardItems: sprintTasks.map((task) => ({
        id: String(task.id),
        title: task.title,
        description: task.description,
        category: task.category || task.tag,
        status: toBoardTaskStatus(task),
        assignees: task.assignees || task.sprintMembers || [],
        assignedUserUids: task.assigneeFirebaseUids?.length
          ? task.assigneeFirebaseUids
          : task.assigneeFirebaseUid
            ? [task.assigneeFirebaseUid]
            : task.assignee_firebase_uid
              ? [task.assignee_firebase_uid]
              : [],
        startDate: task.startDate || task.start_date || undefined,
        due: task.due === '—' ? undefined : task.due,
        dueDateKey: task.date || undefined,
        priority: toBoardPriority(task.priority)
      })),
      descriptionAttachments: [
        ...(sprint.attachments || []).map((file, index) => ({
          ...file,
          attachmentSource: 'sprint' as const,
          sprintId: String(sprintId),
          attachmentIndex: Number(file.attachment_index ?? index)
        })),
        ...sprintTasks.flatMap((task) => [
          ...(task.descriptionAttachments || []).map((file, index) => ({
            ...file,
            attachmentSource: 'description' as const,
            taskId: String(task.taskId || task.task_id || task.id),
            attachmentIndex: Number(file.attachment_index ?? index)
          })),
          ...(task.taskSubmissionAttachments || []).map((file, index) => ({
            ...file,
            attachmentSource: 'submission' as const,
            taskId: String(task.taskId || task.task_id || task.id),
            attachmentIndex: Number(file.attachment_index ?? index)
          }))
        ])
      ],
      comments: 0,
      commentsList: []
    };
    return (
      <>
        <TaskDetails
          task={sprintTask}
          project={project}
          loading={sprintTasksLoading}
          error={sprintTasksError}
          onRetry={() => setSprintTasksRetryCount((count) => count + 1)}
          isProjectOwner={isCurrentUserProjectCreator}
          onOpenBoardTask={(taskId) => openFullTaskView(taskId, project.name, true)}
          onMoveBoardCard={handleMoveBoardCard}
          onUploadAttachment={
            isCurrentUserProjectCreator
              ? (taskId, files) =>
                  handleUploadAttachment(taskId, files, project.projectId, String(sprintId))
              : undefined
          }
          currentUserUid={
            firebaseUser?.uid || currentUser.firebaseUid || currentUser.uid
          }
          currentUserEmail={firebaseUser?.email || currentUser.email}
          onAddTask={
            isCurrentUserProjectCreator
              ? () => {
                  setActiveModal({
                    type: 'createTask',
                    projectId: project.projectId,
                    sprintId: String(sprintId)
                  });
                }
              : undefined
          }
          onAssignTeamMember={
            isCurrentUserProjectCreator
              ? () => {
                  setActiveModal({
                    type: 'assignSprintTask',
                    projectId: project.projectId,
                    sprintId: String(sprintId)
                  });
                }
              : undefined
          }
        />
        {taskDrawer}
      </>
    );
  }

  if (!project) {
    return (
      <div role="status" style={{ padding: 24 }}>
        No project is available to display.
      </div>
    );
  }

  return (
    <>
      <ProjectOverview
        project={project}
        allProjects={projects}
        tasks={tasks}
        allTasks={allTasks}
        currentUserUid={firebaseUser?.uid}
        canViewTaskMetrics={isCurrentUserProjectCreator}
        onSelectProject={(projectId) => {
          const selected = projects.find((item) => item.projectId === projectId);
          if (selected) switchView(selected.name);
        }}
        onOpenProgressAside={(taskId) => openFullTaskView(taskId, project.name)}
        onToggleTaskDone={(taskId) => {
          const task = tasks.find((item) => String(item.id) === String(taskId));
          if (task) {
            void moveTaskStatus(taskId, task.status === 'Done' ? 'To do' : 'Done');
          }
        }}
        onCreateSprint={(projectId) =>
          setActiveModal({
            type: 'addSprint',
            projectId
          })
        }
        onInviteMembers={(projectId) =>
          setActiveModal({
            type: 'inviteCollaborator',
            projectId
          })
        }
        onOfferHelp={async (authorUid) => {
          const conversation = await createConversation({
            type: 'direct',
            memberFirebaseUids: [authorUid]
          });
          if (conversation) switchView('Messages');
        }}
      />
      {taskDrawer}
    </>
  );
};

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar as CalendarIcon,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  Download,
  Eye,
  ExternalLink,
  FileText,
  Flag,
  Kanban,
  Link2,
  List as ListIcon,
  LoaderCircle,
  MoreHorizontal,
  Plus,
  SlidersHorizontal,
  Trash2,
  UserPlus,
  X
} from 'lucide-react';
import type {
  BoardCardItem,
  BoardColumnStatus,
  Project,
  ProjectMember,
  TaskAttachment,
  TaskComment,
  TaskItem,
  TaskPriority,
  TaskSubtask
} from '../../types/taskViewer';
import type { MediaAttachment } from '../../types/dashboard';
import { PersonAvatar } from './PersonAvatar';
import { TaskMediaEditor, TaskMediaPlayers } from '../TaskMediaEditor';
import { FileTypeIcon, formatFileSize } from '../../utils/fileIcons';
import { api } from '../../services/api';
import styles from './TaskDetails.module.css';

type TaskViewerTab = 'overview' | 'list' | 'board' | 'files';
type TaskAsideTab = 'subtasks' | 'comments' | 'activities';
type DueFilterKey = 'all' | 'overdue' | 'unscheduled' | `date:${string}`;
type PriorityFilterKey = 'all' | TaskPriority;
type ToolbarDropdown = 'due' | 'assignee' | 'priority' | 'advance' | null;

export interface TaskDetailsProps {
  task: TaskItem | null;
  project?: Project | null;
  comments?: TaskComment[];
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onClose?: () => void;
  asideMode?: boolean;
  isProjectOwner?: boolean;
  onOpenBoardTask?: (taskId: string | number) => void;
  onMoveBoardCard?: (
    taskId: string | number,
    status: BoardColumnStatus
  ) => Promise<boolean>;
  onSubmitTask?: (
    taskId: string | number,
    note: string,
    links: string[],
    attachments: MediaAttachment[]
  ) => Promise<boolean>;
  onReviewTask?: (
    taskId: string | number,
    decision: 'accept' | 'request_changes',
    comment: string
  ) => Promise<boolean>;
  currentUserUid?: string;
  currentUserEmail?: string;
  onAddTask?: () => void;
  onAssignTeamMember?: () => void;
  onToggleSubtask?: (taskId: string | number, subtaskId: string) => void;
  onAddComment?: (
    taskId: string | number,
    text: string,
    attachments: MediaAttachment[]
  ) => Promise<boolean>;
  onUploadAttachment?: (
    taskId: string | number,
    files: TaskAttachment[]
  ) => Promise<TaskAttachment[]>;
}

const BOARD_COLUMNS: Array<{
  status: BoardColumnStatus;
  toneClass: string;
}> = [
    { status: 'To do', toneClass: 'tone-todo' },
    { status: 'In Progress', toneClass: 'tone-in-progress' },
    { status: 'Pending', toneClass: 'tone-pending' },
    { status: 'Done', toneClass: 'tone-done' },
    { status: 'Backlog', toneClass: 'tone-backlog' }
  ];

function areBoardItemSnapshotsEqual(
  current: BoardCardItem[],
  incoming: BoardCardItem[]
): boolean {
  if (current.length !== incoming.length) return false;

  return current.every((item, index) => {
    const next = incoming[index];
    if (
      item.id !== next.id ||
      item.title !== next.title ||
      item.description !== next.description ||
      item.category !== next.category ||
      item.status !== next.status ||
      item.startDate !== next.startDate ||
      item.due !== next.due ||
      item.dueDateKey !== next.dueDateKey ||
      item.priority !== next.priority ||
      item.progress !== next.progress ||
      item.overdue !== next.overdue
    ) {
      return false;
    }

    const assignedUids = item.assignedUserUids || [];
    const nextAssignedUids = next.assignedUserUids || [];
    if (
      assignedUids.length !== nextAssignedUids.length ||
      assignedUids.some((uid, uidIndex) => uid !== nextAssignedUids[uidIndex])
    ) {
      return false;
    }

    return (
      item.assignees.length === next.assignees.length &&
      item.assignees.every((person, personIndex) => {
        const nextPerson = next.assignees[personIndex];
        return (
          person.firebaseUid === nextPerson.firebaseUid &&
          person.firebase_uid === nextPerson.firebase_uid &&
          person.uid === nextPerson.uid &&
          person.userId === nextPerson.userId &&
          person.email === nextPerson.email &&
          person.name === nextPerson.name &&
          person.initials === nextPerson.initials &&
          person.profileImage === nextPerson.profileImage &&
          person.profile_image === nextPerson.profile_image &&
          person.photoURL === nextPerson.photoURL &&
          person.tone === nextPerson.tone
        );
      })
    );
  });
}

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(`${String(value).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, {
    timeZone: 'UTC',
    dateStyle: 'medium'
  }).format(date);
}

function formatActivityTime(raw?: string | null): string {
  if (!raw) return 'Recently';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return String(raw);
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(parsed);
}

function getTaskFileMimeType(file: File): string {
  const provided = file.type.trim().toLowerCase();
  if (provided && provided !== 'application/octet-stream') return provided;
  const extension = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
  const mimeByExtension: Record<string, string> = {
    avif: 'image/avif',
    gif: 'image/gif',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    m4a: 'audio/mp4',
    mp3: 'audio/mpeg',
    mp4: 'video/mp4',
    pdf: 'application/pdf',
    png: 'image/png',
    wav: 'audio/wav',
    webm: 'video/webm',
    webp: 'image/webp'
  };
  return mimeByExtension[extension] || provided || 'application/octet-stream';
}

function getAsideTagTone(tag: string) {
  switch (tag.trim().toLowerCase()) {
    case 'product':
      return 'aside-tag-product';
    case 'urgent':
      return 'aside-tag-urgent';
    case 'high':
      return 'aside-tag-high';
    case 'medium':
      return 'aside-tag-medium';
    case 'low':
      return 'aside-tag-low';
    default:
      return 'aside-tag-default';
  }
}

export const TaskDetails: React.FC<TaskDetailsProps> = ({
  task,
  project,
  comments: propComments,
  loading = false,
  error = '',
  onRetry,
  onClose,
  asideMode = false,
  isProjectOwner = false,
  onOpenBoardTask,
  onMoveBoardCard,
  onSubmitTask,
  onReviewTask,
  currentUserUid,
  currentUserEmail,
  onAddTask,
  onAssignTeamMember,
  onToggleSubtask,
  onAddComment,
  onUploadAttachment
}) => {
  const [activeTab, setActiveTab] = useState<TaskViewerTab>('overview');
  const [activeAsideTab, setActiveAsideTab] = useState<TaskAsideTab>('subtasks');
  const [showAllActivity, setShowAllActivity] = useState<boolean>(false);
  const [commentDraft, setCommentDraft] = useState<string>('');
  const [commentAttachments, setCommentAttachments] = useState<MediaAttachment[]>([]);
  const [commentBusy, setCommentBusy] = useState<boolean>(false);
  const [commentError, setCommentError] = useState<string>('');
  const [submissionNote, setSubmissionNote] = useState<string>('');
  const [submissionLinksDraft, setSubmissionLinksDraft] = useState<string>('');
  const [submissionAttachments, setSubmissionAttachments] = useState<MediaAttachment[]>([]);
  const [submissionError, setSubmissionError] = useState<string>('');
  const [submissionBusy, setSubmissionBusy] = useState<boolean>(false);
  const [reviewComment, setReviewComment] = useState<string>('');
  const [reviewError, setReviewError] = useState<string>('');
  const [reviewBusy, setReviewBusy] = useState<boolean>(false);
  const [shareCopied, setShareCopied] = useState<boolean>(false);
  const [, setEditingTitle] = useState<boolean>(false);

  // Interactive Board / List / Calendar / Files state (seeded with mock data for now)
  const [boardItems, setBoardItems] = useState<BoardCardItem[]>([]);
  const [localFiles, setLocalFiles] = useState<TaskAttachment[]>([]);
  const [dueFilter, setDueFilter] = useState<DueFilterKey>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<PriorityFilterKey>('all');
  const [statusFilter, setStatusFilter] = useState<BoardColumnStatus | 'all'>('all');
  const [openToolbarDropdown, setOpenToolbarDropdown] = useState<ToolbarDropdown>(null);
  const [openCardMenuId, setOpenCardMenuId] = useState<string | null>(null);
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [dragOverColumn, setDragOverColumn] = useState<BoardColumnStatus | null>(null);
  const [creatingInColumn, setCreatingInColumn] = useState<BoardColumnStatus | null>(null);
  const [newCardTitle, setNewCardTitle] = useState<string>('');
  const [newCardPriority, setNewCardPriority] = useState<TaskPriority>('medium');
  const [startingCardId, setStartingCardId] = useState<string | null>(null);
  const [fileError, setFileError] = useState('');
  const [fileBusy, setFileBusy] = useState(false);
  const [hiddenAttachmentIds, setHiddenAttachmentIds] = useState<Set<string>>(
    () => new Set()
  );
  const [filePreview, setFilePreview] = useState<{
    name: string;
    mimeType: string;
    dataUrl: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const commentsListRef = useRef<HTMLDivElement | null>(null);
  const taskViewerClassName = `${styles['task-viewer-shell']} ${
    asideMode ? styles['task-viewer-aside'] : ''
  }`;

  useEffect(() => {
    const incomingItems = task?.boardItems || [];
    setBoardItems((currentItems) =>
      areBoardItemSnapshotsEqual(currentItems, incomingItems) ? currentItems : incomingItems
    );
  }, [task?.id, task?.title, task?.boardItems]);

  useEffect(() => {
    setDueFilter('all');
    setAssigneeFilter('all');
    setPriorityFilter('all');
    setStatusFilter('all');
    setActiveAsideTab('subtasks');
    setLocalFiles([]);
    setHiddenAttachmentIds(new Set());
    setFileError('');
    setFilePreview(null);
  }, [task?.id]);

  const taskSubmissionRef = useRef({
    note: task?.taskSubmissionNote || '',
    links: task?.taskSubmissionLinks || []
  });
  useEffect(() => {
    taskSubmissionRef.current = {
      note: task?.taskSubmissionNote || '',
      links: task?.taskSubmissionLinks || []
    };
  }, [task?.taskSubmissionNote, task?.taskSubmissionLinks]);

  useEffect(() => {
    setSubmissionNote(taskSubmissionRef.current.note);
    setSubmissionLinksDraft(taskSubmissionRef.current.links.join('\n'));
    setSubmissionAttachments([]);
    setSubmissionError('');
    setReviewComment('');
    setReviewError('');
  }, [task?.id]);

  useEffect(() => {
    const handleDocClick = (event: MouseEvent) => {
      if (toolbarRef.current && !toolbarRef.current.contains(event.target as Node)) {
        setOpenToolbarDropdown(null);
      }
      setOpenCardMenuId(null);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenToolbarDropdown(null);
        setOpenCardMenuId(null);
        setEditingTitle(false);
        setCreatingInColumn(null);
      }
    };
    document.addEventListener('click', handleDocClick);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('click', handleDocClick);
      window.removeEventListener('keydown', handleKey);
    };
  }, []);

  const assignees: ProjectMember[] = useMemo(() => {
    if (!task) return [];
    if (Array.isArray(task.assignees)) {
      return task.assignees;
    }
    return [];
  }, [task]);

  const ownerPerson: ProjectMember = useMemo(() => {
    if (task?.owner) return task.owner;
    if (project) {
      return {
        firebaseUid: project.creatorFirebaseUid || undefined,
        name: project.creatorName || 'Project Owner',
        email: project.creatorEmail,
        initials: project.creatorInitials,
        profileImage: project.creatorProfileImage,
        tone: project.creatorTone || 'indigo',
        role: 'Project Owner'
      };
    }
    return {
      name: 'Task Owner',
      initials: 'TO',
      tone: 'indigo',
      role: 'Task Owner'
    };
  }, [task?.owner, project]);

  const submissionAuthor: ProjectMember = useMemo(() => {
    const assignedUid = String(task?.assigneeFirebaseUid || '');
    const submittedUid = String(task?.taskSubmittedByFirebaseUid || assignedUid);
    const assignee = assignees.find((person) => {
      const uid = String(person.firebaseUid || person.firebase_uid || person.uid || '');
      return uid && uid === (submittedUid || assignedUid);
    });
    const name = task?.assigneeName || assignee?.name || 'Assigned teammate';
    return {
      ...assignee,
      firebaseUid: submittedUid || assignedUid || undefined,
      name,
      initials: assignee?.initials,
      profileImage:
        task?.assigneeProfileImage ||
        assignee?.profileImage ||
        assignee?.profile_image ||
        assignee?.photoURL ||
        ''
    };
  }, [task, assignees]);

  const subtasks: TaskSubtask[] = Array.isArray(task?.subtasks) ? task.subtasks : [];
  const comments: TaskComment[] = useMemo(
    () => propComments || task?.commentsList || [],
    [propComments, task?.commentsList]
  );
  const asideTabs: Array<{ id: TaskAsideTab; label: string }> = [
    { id: 'subtasks', label: 'Subtasks' },
    { id: 'comments', label: 'Comments' },
    { id: 'activities', label: 'Activities' }
  ];
  const submissionLinks = Array.isArray(task?.taskSubmissionLinks)
    ? task.taskSubmissionLinks.filter((link) => typeof link === 'string' && link.trim())
    : [];

  useEffect(() => {
    if (activeAsideTab === 'comments' && commentsListRef.current) {
      commentsListRef.current.scrollTop = commentsListRef.current.scrollHeight;
    }
  }, [activeAsideTab, comments.length, task?.id]);

  const attachments: TaskAttachment[] = useMemo(() => {
    const descriptionFiles: TaskAttachment[] = Array.isArray(task?.descriptionAttachments)
      ? task.descriptionAttachments.map((file, index) => ({
          ...file,
          attachmentSource:
            (file.attachmentSource as TaskAttachment['attachmentSource']) || 'description',
          attachmentIndex: Number(file.attachmentIndex ?? file.attachment_index ?? index)
        }))
      : [];
    const submissionFiles: TaskAttachment[] = Array.isArray(task?.taskSubmissionAttachments)
      ? task.taskSubmissionAttachments.map((file, index) => ({
          ...file,
          attachmentSource:
            (file.attachmentSource as TaskAttachment['attachmentSource']) || 'submission',
          attachmentIndex: Number(file.attachmentIndex ?? file.attachment_index ?? index)
        }))
      : [];
    const merged = [...localFiles, ...descriptionFiles, ...submissionFiles];
    return merged.filter((file, index) => {
      const id = String(file.id || '');
      return (
        (!id || !hiddenAttachmentIds.has(id)) &&
        (!id || merged.findIndex((candidate) => String(candidate.id || '') === id) === index)
      );
    });
  }, [task, localFiles, hiddenAttachmentIds]);

  const activityItems = useMemo(() => {
    const base = Array.isArray(task?.activity)
      ? task.activity.map((item) => ({
        ...item,
        time: formatActivityTime(item.time)
      }))
      : [];
    comments.forEach((c, idx) => {
      base.push({
        id: `comment-act-${c.id || idx}`,
        text: `${c.authorName || c.author || 'Teammate'} commented: ${c.text || c.body || ''}`,
        time: formatActivityTime(c.createdAt || c.created_at || 'Today')
      });
    });
    if (base.length === 0 && task) {
      base.push({
        id: 'act-created',
        text: `${task.title} created`,
        time: formatActivityTime(task.updatedAt || task.createdAt || 'Today')
      });
    }
    return showAllActivity ? base : base.slice(0, 3);
  }, [task, comments, showAllActivity]);

  const summaryHeadline = useMemo(() => {
    if (!task) return 'This Task on track!';
    if (task.status === 'Done') return 'This Task is completed!';
    if (task.status === 'Blocked') return 'Needs attention on blocked task';
    return 'This Task on track!';
  }, [task]);

  const allKnownMembers = useMemo(() => {
    const map = new Map<string, ProjectMember>();
    assignees.forEach((m) => {
      const key = m.name || m.email || '';
      if (key && !map.has(key)) map.set(key, m);
    });
    return Array.from(map.values());
  }, [assignees]);

  const dueDateOptions = useMemo(() => {
    const dateKeys = [...new Set(
      boardItems
        .map((item) => item.dueDateKey?.slice(0, 10))
        .filter((date): date is string => Boolean(date && /^\d{4}-\d{2}-\d{2}$/.test(date)))
    )].sort();
    return dateKeys.map((date) => ({
      key: `date:${date}` as DueFilterKey,
      date,
      label: formatDate(date)
    }));
  }, [boardItems]);

  const todayDateKey = (() => {
    const today = new Date();
    return [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0')
    ].join('-');
  })();

  const filteredBoardItems = useMemo(() => {
    return boardItems.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (priorityFilter !== 'all') {
        if ((item.priority || '') !== priorityFilter) return false;
      }
      const dueDateKey = item.dueDateKey?.slice(0, 10);
      if (dueFilter.startsWith('date:') && dueDateKey !== dueFilter.slice(5)) return false;
      if (
        dueFilter === 'overdue' &&
        (!dueDateKey ||
          dueDateKey >= todayDateKey ||
          item.status === 'Done' ||
          item.status === 'Backlog')
      ) return false;
      if (dueFilter === 'unscheduled' && dueDateKey) return false;
      if (assigneeFilter !== 'all') {
        if (assigneeFilter === 'unassigned') {
          if (item.assignees.length > 0) return false;
        } else if (!item.assignees.some((a) => (a.name || '') === assigneeFilter)) {
          return false;
        }
      }
      return true;
    });
  }, [boardItems, statusFilter, priorityFilter, dueFilter, assigneeFilter, todayDateKey]);

  const activeAdvanceCount = statusFilter !== 'all' ? 1 : 0;
  const hasAnyFilter =
    dueFilter !== 'all' ||
    assigneeFilter !== 'all' ||
    priorityFilter !== 'all' ||
    statusFilter !== 'all';

  const dueFilterLabel =
    dueFilter === 'all'
      ? 'All'
      : dueFilter === 'overdue'
        ? 'Overdue'
        : dueFilter === 'unscheduled'
          ? 'No date'
          : dueDateOptions.find((option) => option.key === dueFilter)?.label || 'All';

  const priorityFilterLabel =
    priorityFilter === 'all'
      ? 'All'
      : {
          none: 'No Priority',
          low: 'Low',
          medium: 'Medium',
          high: 'High',
          urgent: 'Urgent'
        }[priorityFilter];

  const isAssignedToCurrentUser = (card: BoardCardItem) => {
    const currentUid = currentUserUid?.trim().toLowerCase();
    const currentEmail = currentUserEmail?.trim().toLowerCase();
    if (!currentUid && !currentEmail) return false;
    if (
      currentUid &&
      card.assignedUserUids?.some((uid) => uid.trim().toLowerCase() === currentUid)
    ) {
      return true;
    }

    return card.assignees.some((assignee) => {
      const assigneeUid = (
        assignee.firebaseUid ||
        assignee.firebase_uid ||
        assignee.uid ||
        assignee.userId ||
        ''
      )
        .trim()
        .toLowerCase();
      const assigneeEmail = (assignee.email || '').trim().toLowerCase();

      return Boolean(
        (currentUid && assigneeUid && currentUid === assigneeUid) ||
        (currentEmail && assigneeEmail && currentEmail === assigneeEmail)
      );
    });
  };

  const moveBoardCard = async (
    cardId: string,
    nextStatus: BoardColumnStatus
  ): Promise<boolean> => {
    const card = boardItems.find((item) => item.id === cardId);
    if (!card || !isAssignedToCurrentUser(card)) return false;

    const previousStatus = card.status;
    const previousProgress = card.progress;
    setBoardItems((prev) =>
      prev.map((card) =>
        card.id === cardId
          ? {
              ...card,
              status: nextStatus,
              progress:
                nextStatus === 'Done'
                  ? 100
                  : nextStatus === 'In Progress'
                    ? card.progress || 45
                    : 0
            }
          : card
      )
    );

    if (!onMoveBoardCard) return true;

    const saved = await onMoveBoardCard(cardId, nextStatus);
    if (!saved) {
      setBoardItems((prev) =>
        prev.map((item) =>
          item.id === cardId && item.status === nextStatus
            ? { ...item, status: previousStatus, progress: previousProgress }
            : item
        )
      );
    }
    return saved;
  };

  const deleteBoardCard = (cardId: string) => {
    setBoardItems((prev) => prev.filter((c) => c.id !== cardId));
  };

  const handleCreateBoardCard = (event: React.FormEvent) => {
    event.preventDefault();
    const title = newCardTitle.trim();
    if (!title || !creatingInColumn) return;
    const nextItem: BoardCardItem = {
      id: `b-${Date.now()}`,
      title,
      status: creatingInColumn,
      assignees: assignees.length ? [assignees[0]] : [],
      assignedUserUids: assignees
        .map((assignee) => assignee.firebaseUid || assignee.firebase_uid || assignee.uid || '')
        .filter(Boolean),
      due: 'March 18 - 10:00AM',
      dueDateKey: '2026-03-18',
      priority: newCardPriority,
      progress: creatingInColumn === 'In Progress' ? 35 : 0
    };
    setBoardItems((prev) => [nextItem, ...prev]);
    setNewCardTitle('');
    setCreatingInColumn(null);
  };

  const handleCommentSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = commentDraft.trim();
    if (!task || (!trimmed && commentAttachments.length === 0) || !onAddComment || commentBusy) return;
    setCommentBusy(true);
    setCommentError('');
    try {
      const saved = await onAddComment(task.id, trimmed, commentAttachments);
      if (saved) {
        setCommentDraft('');
        setCommentAttachments([]);
      } else {
        setCommentError('The comment could not be posted. Please try again.');
      }
    } finally {
      setCommentBusy(false);
    }
  };

  const handleSubmitTask = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!task || !onSubmitTask || submissionBusy) return;
    const note = submissionNote.trim();
    const links = [
      ...new Set(
        submissionLinksDraft
          .split(/\r?\n/)
          .map((link) => link.trim())
          .filter(Boolean)
      )
    ];
    if (!note && !links.length && !submissionAttachments.length) {
      setSubmissionError('Add a note, a link, or at least one attachment before submitting.');
      return;
    }
    if (note.length > 5000 || links.length > 10) {
      setSubmissionError(
        note.length > 5000
          ? 'Submission notes cannot exceed 5,000 characters.'
          : 'Add no more than 10 links.'
      );
      return;
    }
    setSubmissionBusy(true);
    setSubmissionError('');
    try {
      const saved = await onSubmitTask(task.id, note, links, submissionAttachments);
      if (saved) {
        setSubmissionAttachments([]);
        setSubmissionError('');
      } else {
        setSubmissionError('The task submission could not be saved. Please try again.');
      }
    } finally {
      setSubmissionBusy(false);
    }
  };

  const handleReviewTask = async (decision: 'accept' | 'request_changes') => {
    if (!task || !onReviewTask || reviewBusy) return;
    const comment = reviewComment.trim();
    if (decision === 'request_changes' && !comment) {
      setReviewError('Add feedback explaining the requested changes.');
      return;
    }
    setReviewBusy(true);
    setReviewError('');
    try {
      const saved = await onReviewTask(task.id, decision, comment);
      if (saved) setReviewComment('');
      else setReviewError('The task review could not be saved. Please try again.');
    } finally {
      setReviewBusy(false);
    }
  };

  const handleFileChange = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    if (!isProjectOwner || !task || files.length === 0 || !onUploadAttachment) {
      event.target.value = '';
      return;
    }
    if (files.length > 10 || files.some((file) => file.size > 100 * 1024 * 1024)) {
      setActiveTab('files');
      setFileError('Choose no more than 10 files, each no larger than 100 MB.');
      event.target.value = '';
      return;
    }

    setFileBusy(true);
    setFileError('');
    try {
      const payload = await Promise.all(
        files.map(
          (file) =>
            new Promise<TaskAttachment>((resolve, reject) => {
              const reader = new FileReader();
              const mediaType = getTaskFileMimeType(file);
              reader.onload = () =>
                resolve({
                fileName: file.name,
                name: file.name,
                mediaType,
                mimeType: mediaType,
                size: file.size,
                data: String(reader.result || '')
                });
              reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
              reader.readAsDataURL(file.slice(0, file.size, mediaType));
            })
        )
      );
      const uploaded = await onUploadAttachment(task.id, payload);
      setLocalFiles((current) => [...uploaded, ...current]);
      setActiveTab('files');
    } catch (uploadError) {
      setActiveTab('files');
      setFileError(
        uploadError instanceof Error
          ? uploadError.message
          : 'The selected files could not be uploaded.'
      );
    } finally {
      setFileBusy(false);
      event.target.value = '';
    }
  };

  const getAttachmentDataUrl = async (file: TaskAttachment): Promise<string> => {
    const directDataUrl = String(file.data || file.dataUrl || file.data_url || '');
    if (directDataUrl.startsWith('data:')) return directDataUrl;

    const projectId = String(project?.projectId || '');
    const taskId = String(file.taskId || task?.taskId || task?.task_id || task?.id || '');
    const source = file.attachmentSource || 'description';
    const index = Number(file.attachmentIndex);
    if (!projectId || !Number.isSafeInteger(index) || index < 0) {
      throw new Error('This file is missing its attachment reference. Refresh and try again.');
    }
    if (source === 'sprint') {
      const sprintId = String(file.sprintId || task?.sprintId || task?.sprint_id || '');
      if (!sprintId) {
        throw new Error('This file is missing its sprint reference. Refresh the sprint and try again.');
      }
      const sprintResponse = await api.get(
        `/projects/${encodeURIComponent(projectId)}/sprints/${encodeURIComponent(sprintId)}/attachments/${index}`
      );
      const sprintAttachment = sprintResponse?.data?.attachment;
      const sprintDataUrl =
        sprintAttachment?.data || sprintAttachment?.dataUrl || sprintAttachment?.data_url;
      if (typeof sprintDataUrl !== 'string' || !sprintDataUrl.startsWith('data:')) {
        throw new Error('The server did not return file content.');
      }
      return sprintDataUrl;
    }
    if (!taskId || taskId.startsWith('sprint-')) {
      throw new Error('This file is missing its task reference. Refresh the sprint and try again.');
    }
    const route = source === 'submission' ? 'submission-attachments' : 'attachments';
    const response = await api.get(
      `/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/${route}/${index}`
    );
    const attachment = response?.data?.attachment;
    const dataUrl = attachment?.data || attachment?.dataUrl || attachment?.data_url;
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
      throw new Error('The server did not return file content.');
    }
    return dataUrl;
  };

  const handlePreviewFile = async (file: TaskAttachment) => {
    setFileBusy(true);
    setFileError('');
    try {
      const dataUrl = await getAttachmentDataUrl(file);
      setFilePreview({
        name: String(file.name || file.fileName || 'Attachment'),
        mimeType: String(file.mediaType || file.mimeType || file.type || '').toLowerCase(),
        dataUrl
      });
    } catch (previewError) {
      setFileError(
        previewError instanceof Error ? previewError.message : 'The file could not be opened.'
      );
    } finally {
      setFileBusy(false);
    }
  };

  const handleDownloadFile = async (file: TaskAttachment) => {
    setFileBusy(true);
    setFileError('');
    try {
      const dataUrl = await getAttachmentDataUrl(file);
      const blob = await (await fetch(dataUrl)).blob();
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = String(file.name || file.fileName || 'download');
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (downloadError) {
      setFileError(
        downloadError instanceof Error
          ? downloadError.message
          : 'The file could not be downloaded.'
      );
    } finally {
      setFileBusy(false);
    }
  };

  const handleRemoveFileForMe = async (file: TaskAttachment) => {
    const projectId = String(project?.projectId || '');
    const taskId = String(file.taskId || task?.taskId || task?.task_id || task?.id || '');
    const attachmentId = String(file.id || '');
    const source = file.attachmentSource || 'description';
    if (!projectId || !attachmentId) {
      setFileError('This file cannot be removed because its saved reference is missing.');
      return;
    }

    setFileBusy(true);
    setFileError('');
    try {
      if (source === 'sprint' || !taskId || taskId.startsWith('sprint-')) {
        setHiddenAttachmentIds((current) => new Set(current).add(attachmentId));
        setLocalFiles((current) => current.filter((item) => String(item.id || '') !== attachmentId));
        return;
      }
      const response = await api.delete(
        `/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/attachments/${source}/${encodeURIComponent(attachmentId)}`
      );
      if (response?.success !== true) {
        throw new Error(response?.message || 'The file could not be removed from your view.');
      }
      setHiddenAttachmentIds((current) => new Set(current).add(attachmentId));
      setLocalFiles((current) => current.filter((item) => String(item.id || '') !== attachmentId));
    } catch (removeError) {
      setFileError(
        removeError instanceof Error
          ? removeError.message
          : 'The file could not be removed from your view.'
      );
    } finally {
      setFileBusy(false);
    }
  };

  const renderFilePreview = () => {
    if (!filePreview) return null;
    return (
      <div
        className={styles['file-preview-backdrop']}
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) setFilePreview(null);
        }}
      >
        <section
          className={styles['file-preview-dialog']}
          role="dialog"
          aria-modal="true"
          aria-label={`Preview ${filePreview.name}`}
        >
          <header className={styles['file-preview-header']}>
            <div className={styles['file-preview-title']}>
              <FileTypeIcon
                fileName={filePreview.name}
                mimeType={filePreview.mimeType}
                size={20}
              />
              <strong title={filePreview.name}>{filePreview.name}</strong>
            </div>
            <button
              type="button"
              aria-label="Close file preview"
              onClick={() => setFilePreview(null)}
            >
              <X size={18} />
            </button>
          </header>
          <div className={styles['file-preview-content']}>
            {filePreview.mimeType.startsWith('image/') &&
            filePreview.mimeType !== 'image/svg+xml' ? (
              <img src={filePreview.dataUrl} alt={filePreview.name} />
            ) : filePreview.mimeType.startsWith('video/') ? (
              <video src={filePreview.dataUrl} controls />
            ) : filePreview.mimeType.startsWith('audio/') ? (
              <audio src={filePreview.dataUrl} controls />
            ) : filePreview.mimeType === 'application/pdf' ? (
              <iframe
                title={`Preview of ${filePreview.name}`}
                src={filePreview.dataUrl}
              />
            ) : ['text/plain', 'text/csv', 'application/json'].includes(
                filePreview.mimeType
              ) ? (
              <iframe
                title={`Preview of ${filePreview.name}`}
                src={filePreview.dataUrl}
                sandbox=""
              />
            ) : (
              <div className={styles['file-preview-unavailable']}>
                <FileTypeIcon
                  fileName={filePreview.name}
                  mimeType={filePreview.mimeType}
                  size={40}
                />
                <p>
                  This file type cannot be previewed in the dashboard. Download it to open it with a
                  compatible app.
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
    );
  };

  const renderColumnStatusIcon = (status: BoardColumnStatus) => {
    if (status === 'In Progress') return <Clock size={12} strokeWidth={2.2} />;
    if (status === 'Done') {
      return <CheckCircle2 size={12} strokeWidth={2.2} />;
    }
    return <Circle size={12} strokeWidth={2.2} />;
  };

  const renderPriorityFlag = (priority?: TaskPriority | '') => {
    if (!priority || priority === 'none') {
      return (
        <>
          <Flag
            size={13}
            strokeWidth={1.8}
            className={`${styles['card-priority-flag']} ${styles['is-none']}`}
          />
          <span className={`${styles['card-priority-text']} ${styles['is-none']}`}>
            No Priority
          </span>
        </>
      );
    }
    const labels: Record<TaskPriority, string> = {
      none: 'No Priority',
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      urgent: 'Urgent'
    };
    const priorityClasses: Record<TaskPriority, string> = {
      none: styles['is-none'],
      low: styles['is-low'],
      medium: styles['is-medium'],
      high: styles['is-high'],
      urgent: styles['is-urgent']
    };

    return (
      <>
        <Flag
          size={13}
          strokeWidth={2}
          fill="currentColor"
          className={`${styles['card-priority-flag']} ${priorityClasses[priority]}`}
        />
        <span className={`${styles['card-priority-text']} ${priorityClasses[priority]}`}>
          {labels[priority]}
        </span>
      </>
    );
  };

  const renderBoardToolbar = () => (
    <div className={styles['board-toolbar']} ref={toolbarRef}>
      <div className={styles['board-toolbar-left']}>
        {/* Due Date Dropdown */}
        <div className={styles['toolbar-dropdown-wrap']}>
          <button
            type="button"
            className={`${styles['toolbar-filter-btn']} ${dueFilter !== 'all' ? styles['is-filtered'] : ''
              }`}
            onClick={(e) => {
              e.stopPropagation();
              setOpenToolbarDropdown((prev) => (prev === 'due' ? null : 'due'));
            }}
          >
            <span className={styles['toolbar-filter-key']}>Due Date</span>
            <span className={styles['toolbar-filter-val']}>{dueFilterLabel}</span>
            <ChevronDown size={13} strokeWidth={2} />
          </button>
          {openToolbarDropdown === 'due' && (
            <div className={styles['toolbar-popover']} role="menu">
              {[
                { key: 'all' as DueFilterKey, label: 'All' },
                ...dueDateOptions,
                { key: 'overdue' as DueFilterKey, label: 'Overdue' },
                { key: 'unscheduled' as DueFilterKey, label: 'No date' }
              ].map(({ key, label }) => (
                <button
                  key={key}
                  type="button"
                  className={`${styles['filter-option-btn']} ${dueFilter === key ? styles['is-active'] : ''
                    }`}
                  onClick={() => {
                    setDueFilter(key);
                    setOpenToolbarDropdown(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Assignee Dropdown */}
        <div className={styles['toolbar-dropdown-wrap']}>
          <button
            type="button"
            className={`${styles['toolbar-filter-btn']} ${assigneeFilter !== 'all' ? styles['is-filtered'] : ''
              }`}
            onClick={(e) => {
              e.stopPropagation();
              setOpenToolbarDropdown((prev) => (prev === 'assignee' ? null : 'assignee'));
            }}
          >
            <span className={styles['toolbar-filter-key']}>Assignee</span>
            <span className={styles['toolbar-filter-val']}>
              {assigneeFilter === 'all'
                ? 'All'
                : assigneeFilter === 'unassigned'
                  ? 'Unassigned'
                  : assigneeFilter}
            </span>
            <ChevronDown size={13} strokeWidth={2} />
          </button>
          {openToolbarDropdown === 'assignee' && (
            <div className={styles['toolbar-popover']} role="menu">
              <button
                type="button"
                className={`${styles['filter-option-btn']} ${assigneeFilter === 'all' ? styles['is-active'] : ''
                  }`}
                onClick={() => {
                  setAssigneeFilter('all');
                  setOpenToolbarDropdown(null);
                }}
              >
                All
              </button>
              <button
                type="button"
                className={`${styles['filter-option-btn']} ${assigneeFilter === 'unassigned' ? styles['is-active'] : ''
                  }`}
                onClick={() => {
                  setAssigneeFilter('unassigned');
                  setOpenToolbarDropdown(null);
                }}
              >
                Unassigned
              </button>
              {allKnownMembers.map((member) => (
                <button
                  key={member.name}
                  type="button"
                  className={`${styles['filter-option-btn']} ${assigneeFilter === member.name ? styles['is-active'] : ''
                    }`}
                  onClick={() => {
                    setAssigneeFilter(member.name || 'all');
                    setOpenToolbarDropdown(null);
                  }}
                >
                  {member.name}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Priority Dropdown */}
        <div className={styles['toolbar-dropdown-wrap']}>
          <button
            type="button"
            className={`${styles['toolbar-filter-btn']} ${priorityFilter !== 'all' ? styles['is-filtered'] : ''
              }`}
            onClick={(e) => {
              e.stopPropagation();
              setOpenToolbarDropdown((prev) => (prev === 'priority' ? null : 'priority'));
            }}
          >
            <span className={styles['toolbar-filter-key']}>Priority</span>
            <span className={styles['toolbar-filter-val']}>{priorityFilterLabel}</span>
            <ChevronDown size={13} strokeWidth={2} />
          </button>
          {openToolbarDropdown === 'priority' && (
            <div className={styles['toolbar-popover']} role="menu">
              {(
                [
                  ['all', 'All'],
                  ['none', 'No Priority'],
                  ['low', 'Low'],
                  ['medium', 'Medium'],
                  ['high', 'High'],
                  ['urgent', 'Urgent']
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={`${styles['filter-option-btn']} ${priorityFilter === key ? styles['is-active'] : ''
                    }`}
                  onClick={() => {
                    setPriorityFilter(key);
                    setOpenToolbarDropdown(null);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        <span className={styles['toolbar-divider']} aria-hidden="true" />

        {/* Advance Filters */}
        <div className={styles['toolbar-dropdown-wrap']}>
          <button
            type="button"
            className={`${styles['toolbar-filter-btn']} ${activeAdvanceCount > 0 ? styles['is-filtered'] : ''
              }`}
            onClick={(e) => {
              e.stopPropagation();
              setOpenToolbarDropdown((prev) => (prev === 'advance' ? null : 'advance'));
            }}
          >
            <SlidersHorizontal size={13} strokeWidth={2} />
            <span>Advance Filters</span>
            {activeAdvanceCount > 0 && (
              <span className={styles['toolbar-filter-badge']}>{activeAdvanceCount}</span>
            )}
          </button>
          {openToolbarDropdown === 'advance' && (
            <div className={styles['toolbar-popover']} role="menu">
              <div className={styles['advance-popover-heading']}>Column Status</div>
              <button
                type="button"
                className={`${styles['filter-option-btn']} ${statusFilter === 'all' ? styles['is-active'] : ''
                  }`}
                onClick={() => {
                  setStatusFilter('all');
                  setOpenToolbarDropdown(null);
                }}
              >
                All Columns
              </button>
              {BOARD_COLUMNS.map((col) => (
                <button
                  key={col.status}
                  type="button"
                  className={`${styles['filter-option-btn']} ${statusFilter === col.status ? styles['is-active'] : ''
                    }`}
                  onClick={() => {
                    setStatusFilter(col.status);
                    setOpenToolbarDropdown(null);
                  }}
                >
                  {col.status}
                </button>
              ))}
              {hasAnyFilter && (
                <button
                  type="button"
                  className={styles['advance-clear-btn']}
                  onClick={() => {
                    setDueFilter('all');
                    setAssigneeFilter('all');
                    setPriorityFilter('all');
                    setStatusFilter('all');
                    setOpenToolbarDropdown(null);
                  }}
                >
                  Reset Filters
                </button>
              )}
            </div>
          )}
        </div>
      </div>

    </div>
  );

  if (loading) {
    return (
      <div className={taskViewerClassName} role="status" aria-label="Loading task details">
        <div className={styles['skeleton-wrap']}>
          <div className={styles['skeleton-bar']} style={{ width: '40%', height: 28 }} />
          <div className={styles['skeleton-bar']} style={{ width: '100%', height: 42 }} />
          <div className={styles['skeleton-bar']} style={{ width: '75%', height: 110 }} />
        </div>
      </div>
    );
  }

  if (asideMode && task) {
    const taskTags = [...(task.tags || [])];
    const taskCategory = task.category || task.tag;
    if (taskCategory && !taskTags.includes(taskCategory)) taskTags.push(taskCategory);
    if (task.priority && task.priority !== 'none' && !taskTags.includes(task.priority)) {
      taskTags.push(task.priority);
    }
    const completedSubtasks = subtasks.filter((subtask) => subtask.done).length;
    const submissionStatus = task.taskSubmissionStatus || 'Not submitted';
    const currentUid = currentUserUid?.trim().toLowerCase();
    const assignedUid = String(
      task.assigneeFirebaseUid || task.assignee_firebase_uid || ''
    )
      .trim()
      .toLowerCase();
    const assignedUids = Array.isArray(task.assigneeFirebaseUids)
      ? task.assigneeFirebaseUids.map((uid) => uid.trim().toLowerCase())
      : [];
    const isCurrentUserAssigned = Boolean(
      currentUid && (assignedUid === currentUid || assignedUids.includes(currentUid))
    );
    const isSubmittableStatus = !['Pending Review', 'Completed'].includes(submissionStatus);
    const canSubmitTask = Boolean(
      onSubmitTask &&
        (task.taskId || task.task_id) &&
        isCurrentUserAssigned &&
        isSubmittableStatus
    );
    return (
      <div className={`${taskViewerClassName} ${styles['task-aside']}`}>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          disabled={fileBusy}
          aria-hidden="true"
          onChange={handleFileChange}
        />

        {error && (
          <div className={styles['state-banner']} role="alert">
            <span>{error}</span>
            {onRetry && (
              <button type="button" onClick={onRetry}>
                Retry
              </button>
            )}
          </div>
        )}

        <section className={styles['aside-metadata']} aria-label="Task information">
          <dl className={styles['aside-metadata-grid']}>
            <div className={styles['aside-metadata-item']}>
              <dt>
                Status
              </dt>
              <dd>
                {submissionStatus === 'Pending Review' ? 'Pending' : task.status || 'To do'}
              </dd>
            </div>
            <div className={styles['aside-metadata-item']}>
              <dt>
                <CalendarIcon size={13} />
                Due date
              </dt>
              <dd>
                {task.due && task.due !== '—'
                  ? task.due
                  : formatDate(task.due_date || task.date)}
              </dd>
            </div>
            <div className={styles['aside-metadata-item']}>
              <dt>
                <svg
                  width="1em"
                  height="1em"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    fill="currentColor"
                    d="M7 7a5 5 0 1 1 10.001.001A5 5 0 0 1 7 7m11 15H6a1 1 0 0 1-1-1a6.9 6.9 0 0 1 .551-2.725A6.9 6.9 0 0 1 7.05 16.05A6.97 6.97 0 0 1 12 14c1.862 0 3.636.731 4.95 2.05a6.9 6.9 0 0 1 1.499 2.225c.366.862.554 1.789.551 2.725a1 1 0 0 1-1 1"
                  />
                </svg>
                Assignee
              </dt>
              <dd className={styles['aside-assignees']}>
                {assignees.length > 0 ? (
                  assignees.map((member, index) => (
                    <span
                      key={member.firebaseUid || member.firebase_uid || member.email || `${member.name}-${index}`}
                      className={styles['aside-assignee']}
                    >
                      <span>{member.name || member.email || 'Team member'}</span>
                    </span>
                  ))
                ) : (
                  <span className={styles['aside-muted']}>Unassigned</span>
                )}
              </dd>
            </div>
            <div className={styles['aside-metadata-item']}>
              <dt>
                <svg
                  width="1em"
                  height="1em"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    fill="currentColor"
                    d="M20 10V8h-4V4h-2v4h-4V4H8v4H4v2h4v4H4v2h4v4h2v-4h4v4h2v-4h4v-2h-4v-4zm-6 4h-4v-4h4z"
                  />
                </svg>
                Tags
              </dt>
              <dd className={styles['aside-tags']}>
                {taskTags.length > 0 ? (
                  taskTags.map((tag, index) => (
                    <span
                      key={`${tag}-${index}`}
                      className={`${styles['aside-tag']} ${styles[getAsideTagTone(tag)]}`}
                    >
                      {tag}
                    </span>
                  ))
                ) : (
                  <span className={styles['aside-muted']}>No tags</span>
                )}
              </dd>
            </div>
          </dl>
        </section>

        <section className={styles['aside-section']} aria-labelledby="aside-description-heading">
          <h3 id="aside-description-heading" className={styles['aside-section-title']}>
            Description
          </h3>
          <p className={styles['aside-description']}>
            {task.description?.trim() || 'No description provided.'}
          </p>
        </section>

        <section className={styles['aside-section']} aria-labelledby="aside-attachments-heading">
          <div className={styles['aside-section-header']}>
            <h3 id="aside-attachments-heading" className={styles['aside-section-title']}>
              <svg
                width="1em"
                height="1em"
                viewBox="0 0 24 24"
                role="img"
                aria-label="Attachments"
              >
                <path
                  fill="currentColor"
                  d="M18 6h-6a2 2 0 0 0-2-2H6C4.346 4 3 5.346 3 7v10c0 1.654 1.346 3 3 3h12c1.654 0 3-1.346 3-3V9c0-1.654-1.346-3-3-3M6 6h4a2 2 0 0 0 2 2h6a1 1 0 0 1 1 1H5V7a1 1 0 0 1 1-1m12 12H6a1 1 0 0 1-1-1v-7h14v7a1 1 0 0 1-1 1"
                />
              </svg>
              Attachments ({attachments.length + submissionLinks.length})
            </h3>
            {isProjectOwner && onUploadAttachment && (
              <button
                type="button"
                className={styles['aside-upload-button']}
                disabled={fileBusy}
                onClick={() => fileInputRef.current?.click()}
              >
                <Plus size={13} />
                Attach
              </button>
            )}
          </div>
          {fileError && (
            <p className={styles['file-action-error']} role="alert">
              {fileError}
            </p>
          )}
          {attachments.length > 0 || submissionLinks.length > 0 ? (
            <div
              className={styles['aside-attachments']}
              role="table"
              aria-label="Task attachments and links"
            >
              <div className={styles['aside-attachment-table-head']} role="row">
                <span role="columnheader">File or link</span>
                <span role="columnheader">Type</span>
                <span role="columnheader">Size</span>
                <span role="columnheader">Actions</span>
              </div>
              {attachments.map((file, index) => {
                const fileName = String(
                  file.fileName || file.file_name || file.filename || file.name || 'Attachment'
                );
                const mimeType = String(
                  file.mediaType || file.mimeType || file.mime_type || file.type || ''
                );
                const extension = fileName.match(/\.([^.]+)$/)?.[1]?.toUpperCase() || '';
                const numericSize =
                  typeof file.size === 'number'
                    ? file.size
                    : typeof file.size === 'string' && /^\d+$/.test(file.size)
                      ? Number(file.size)
                      : undefined;
                const displaySize =
                  numericSize !== undefined
                    ? formatFileSize(numericSize)
                    : String(file.size || '—');

                return (
                  <div
                    key={file.id || `${fileName}-${index}`}
                    className={styles['aside-attachment-row']}
                    role="row"
                  >
                    <span className={styles['aside-attachment-file']} role="cell">
                      <span className={styles['aside-attachment-icon']} aria-hidden="true">
                        <FileTypeIcon fileName={fileName} mimeType={mimeType} size={21} />
                      </span>
                      <strong title={fileName}>{fileName}</strong>
                    </span>
                    <span className={styles['aside-attachment-extension']} role="cell">
                      {extension ? `.${extension}` : '—'}
                    </span>
                    <span className={styles['aside-attachment-size']} role="cell">
                      {displaySize}
                    </span>
                    <span className={styles['aside-attachment-actions']} role="cell">
                      <button
                        type="button"
                        aria-label={`View ${fileName}`}
                        title="View"
                        disabled={fileBusy}
                        onClick={() => void handlePreviewFile(file)}
                      >
                        <Eye size={14} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Download ${fileName}`}
                        title="Download"
                        disabled={fileBusy}
                        onClick={() => void handleDownloadFile(file)}
                      >
                        <Download size={14} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${fileName} from your files`}
                        title="Remove for me"
                        disabled={fileBusy}
                        onClick={() => void handleRemoveFileForMe(file)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </span>
                  </div>
                );
              })}
              {submissionLinks.map((rawLink, index) => {
                const link = rawLink.trim();
                return (
                  <div
                    key={`submission-link-${index}-${link}`}
                    className={styles['aside-attachment-row']}
                    role="row"
                  >
                    <span className={styles['aside-attachment-file']} role="cell">
                      <span className={styles['aside-attachment-icon']} aria-hidden="true">
                        <Link2 size={17} />
                      </span>
                      <a
                        className={styles['aside-attachment-link']}
                        href={link}
                        target="_blank"
                        rel="noopener noreferrer"
                        title={link}
                      >
                        {link}
                      </a>
                    </span>
                    <span className={styles['aside-attachment-extension']} role="cell">
                      Link
                    </span>
                    <span className={styles['aside-attachment-size']} role="cell">
                      —
                    </span>
                    <span className={styles['aside-attachment-actions']} role="cell">
                      <a
                        href={link}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open link ${link}`}
                        title="Open link"
                      >
                        <ExternalLink size={14} />
                      </a>
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className={styles['aside-muted']}>No attachments yet.</p>
          )}
        </section>

        {Boolean(
          (task.taskId || task.task_id) &&
            (onSubmitTask || submissionStatus !== 'Not submitted')
        ) && (
          <section className={styles['aside-section']} aria-labelledby="aside-submission-heading">
            <h3 id="aside-submission-heading" className={styles['aside-section-title']}>
              Task submission
              <span
                className={`${styles['aside-submission-status']} ${
                  submissionStatus === 'Completed' ? styles['is-completed'] : ''
                }`}
              >
                {submissionStatus}
              </span>
            </h3>
            {submissionStatus !== 'Not submitted' && (
              <div className={styles['aside-submission-content']}>
                <div className={styles['aside-submission-conversation']}>
                  <article
                    className={`${styles['aside-submission-message']} ${
                      currentUserUid && submissionAuthor.firebaseUid === currentUserUid
                        ? styles['is-own-message']
                        : ''
                    }`}
                  >
                    {!(currentUserUid && submissionAuthor.firebaseUid === currentUserUid) && (
                      <PersonAvatar
                        className={styles['aside-person-avatar']}
                        size={30}
                        person={submissionAuthor}
                      />
                    )}
                    <div className={styles['aside-submission-message-content']}>
                      <div className={styles['aside-message-meta']}>
                        <strong>{submissionAuthor.name}</strong>
                        <small>
                          {task.taskSubmittedAt
                            ? `Submitted ${formatActivityTime(task.taskSubmittedAt)}`
                            : 'Submitted for review'}
                        </small>
                      </div>
                      <div className={styles['aside-submission-bubble']}>
                        <p>
                          {task.taskSubmissionNote ||
                            (submissionStatus === 'Pending Review'
                              ? 'Submitted for review.'
                              : 'Task submission')}
                        </p>
                      </div>
                    </div>
                    {currentUserUid && submissionAuthor.firebaseUid === currentUserUid && (
                      <PersonAvatar
                        className={styles['aside-person-avatar']}
                        size={30}
                        person={submissionAuthor}
                      />
                    )}
                  </article>
                  {task.taskReviewComment && (
                    <article
                      className={`${styles['aside-submission-message']} ${
                        currentUserUid && task.taskReviewedByFirebaseUid === currentUserUid
                          ? styles['is-own-message']
                          : ''
                      }`}
                    >
                      {!(currentUserUid && task.taskReviewedByFirebaseUid === currentUserUid) && (
                        <PersonAvatar
                          className={styles['aside-person-avatar']}
                          size={30}
                          person={ownerPerson}
                        />
                      )}
                      <div className={styles['aside-submission-message-content']}>
                        <div className={styles['aside-message-meta']}>
                          <strong>{ownerPerson.name || 'Project Owner'}</strong>
                          <small>
                            {task.taskReviewedAt
                              ? formatActivityTime(task.taskReviewedAt)
                              : 'Review feedback'}
                          </small>
                        </div>
                        <div className={styles['aside-submission-bubble']}>
                          <strong className={styles['aside-review-label']}>
                            Review feedback
                          </strong>
                          <p>{task.taskReviewComment}</p>
                        </div>
                      </div>
                      {currentUserUid &&
                        task.taskReviewedByFirebaseUid === currentUserUid && (
                          <PersonAvatar
                            className={styles['aside-person-avatar']}
                            size={30}
                            person={ownerPerson}
                          />
                        )}
                    </article>
                  )}
                  {submissionStatus === 'Pending Review' && (
                    <p className={styles['aside-submission-timeline']}>
                      Waiting for the project owner to review this submission.
                    </p>
                  )}
                </div>
              </div>
            )}
            {submissionError && (
              <p className={styles['aside-form-error']} role="alert">
                {submissionError}
              </p>
            )}

            {canSubmitTask && task.status === 'In progress' && (
              <form className={styles['aside-submission-form']} onSubmit={handleSubmitTask}>
                <label className={styles['aside-form-label']} htmlFor="task-submission-note">
                  Submission note
                </label>
                <textarea
                  id="task-submission-note"
                  rows={3}
                  maxLength={5000}
                  value={submissionNote}
                  onChange={(event) => setSubmissionNote(event.target.value)}
                  placeholder="Describe the work completed..."
                />
                <label className={styles['aside-form-label']} htmlFor="task-submission-links">
                  Share links (one per line)
                </label>
                <textarea
                  id="task-submission-links"
                  rows={2}
                  value={submissionLinksDraft}
                  onChange={(event) => setSubmissionLinksDraft(event.target.value)}
                  placeholder="https://..."
                />
                <TaskMediaEditor
                  label="Submission files"
                  maxAttachments={10}
                  attachments={submissionAttachments}
                  onChange={setSubmissionAttachments}
                />
                <button
                  type="submit"
                  className={`primary-button gold ${styles['aside-submit-button']}`}
                  disabled={submissionBusy}
                >
                  {submissionBusy ? 'Submitting…' : 'Submit for review'}
                </button>
              </form>
            )}
            {canSubmitTask && task.status !== 'In progress' && (
              <p className={styles['aside-muted']}>
                Move the task to In Progress before submitting it for review.
              </p>
            )}
            {onSubmitTask &&
              !isCurrentUserAssigned &&
              isSubmittableStatus && (
                <p className={styles['aside-muted']}>
                  Only the user assigned to this task can submit it for review.
                </p>
              )}

            {isProjectOwner &&
              submissionStatus === 'Pending Review' &&
              onReviewTask && (
                <div className={styles['aside-review-form']}>
                  <label className={styles['aside-form-label']} htmlFor="task-review-comment">
                    Review feedback
                  </label>
                  <textarea
                    id="task-review-comment"
                    rows={3}
                    maxLength={5000}
                    value={reviewComment}
                    onChange={(event) => setReviewComment(event.target.value)}
                    placeholder="Add feedback for the assignee..."
                  />
                  {reviewError && (
                    <p className={styles['aside-form-error']} role="alert">
                      {reviewError}
                    </p>
                  )}
                  <div className={styles['aside-review-actions']}>
                    <button
                      type="button"
                      disabled={reviewBusy}
                      onClick={() => void handleReviewTask('request_changes')}
                    >
                      Request changes
                    </button>
                    <button
                      type="button"
                      disabled={reviewBusy}
                      onClick={() => void handleReviewTask('accept')}
                    >
                      {reviewBusy ? 'Saving…' : 'Accept submission'}
                    </button>
                  </div>
                </div>
              )}
          </section>
        )}

        <div className={styles['aside-tabs-wrap']}>
          <div className={styles['aside-tabs']} role="tablist" aria-label="Task details">
            {asideTabs.map(({ id: tab, label }) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={activeAsideTab === tab}
                className={`${styles['aside-tab']} ${
                  activeAsideTab === tab ? styles['is-active'] : ''
                }`}
                onClick={() => setActiveAsideTab(tab)}
              >
                {label}
                {tab === 'comments' && comments.length > 0 && (
                  <span className={styles['aside-tab-count']}>{comments.length}</span>
                )}
              </button>
            ))}
          </div>

          {activeAsideTab === 'subtasks' && (
            <section className={styles['aside-tab-panel']} role="tabpanel">
              <div className={styles['aside-subtask-heading-row']}>
                <h3 className={styles['aside-subtask-heading']}>
                  {task.sprint || 'Task checklist'}
                </h3>
                {subtasks.length > 0 && (
                  <span
                    className={styles['aside-subtask-progress']}
                    aria-label={`${completedSubtasks} of ${subtasks.length} subtasks complete`}
                  >
                    <span
                      className={styles['aside-subtask-progress-ring']}
                      aria-hidden="true"
                      style={{
                        background: `conic-gradient(var(--blue-600) ${
                          (completedSubtasks / subtasks.length) * 100
                        }%, var(--line-strong) 0)`
                      }}
                    />
                    {completedSubtasks}/{subtasks.length}
                  </span>
                )}
              </div>
              {subtasks.length > 0 ? (
                <div className={styles['aside-subtasks']}>
                  {subtasks.map((subtask) => (
                    <div key={subtask.id} className={styles['aside-subtask']}>
                      <button
                        type="button"
                        className={`${styles['aside-checkbox']} ${
                          subtask.done ? styles['is-checked'] : ''
                        }`}
                        aria-label={
                          subtask.done
                            ? `Mark ${subtask.title} incomplete`
                            : `Mark ${subtask.title} complete`
                        }
                        onClick={() => onToggleSubtask?.(task.id, subtask.id)}
                      >
                        {subtask.done && <Check size={11} strokeWidth={2.5} />}
                      </button>
                      <span className={subtask.done ? styles['aside-subtask-done'] : ''}>
                        {subtask.title}
                      </span>
                      {subtask.due && (
                        <small className={styles['aside-subtask-due']}>{subtask.due}</small>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className={styles['aside-muted']}>No subtasks added yet.</p>
              )}
            </section>
          )}

          {activeAsideTab === 'comments' && (
            <section className={styles['aside-tab-panel']} role="tabpanel">
              {comments.length > 0 ? (
                <div ref={commentsListRef} className={styles['aside-comments']}>
                  {comments.map((comment, index) => {
                    const authorName = comment.authorName || comment.author || 'Teammate';
                    const authorProfileImage =
                      comment.authorProfileImage ||
                      comment.author_profile_image ||
                      comment.profileImage ||
                      '';
                    const isOwnMessage =
                      Boolean(currentUserUid) && comment.authorUid === currentUserUid;
                    return (
                      <article
                        key={comment.id || index}
                        className={`${styles['aside-submission-message']} ${
                          isOwnMessage ? styles['is-own-message'] : ''
                        }`}
                      >
                        {!isOwnMessage && (
                          <PersonAvatar
                            className={styles['aside-person-avatar']}
                            size={28}
                            person={{ name: authorName, profileImage: authorProfileImage }}
                          />
                        )}
                        <div className={styles['aside-submission-message-content']}>
                          <div className={styles['aside-message-meta']}>
                            <strong>{authorName}</strong>
                            <small>
                              {formatActivityTime(comment.createdAt || comment.created_at)}
                            </small>
                          </div>
                          <div className={styles['aside-submission-bubble']}>
                            {(comment.text || comment.body) && (
                              <p>{comment.text || comment.body}</p>
                            )}
                            {comment.attachments && comment.attachments.length > 0 && (
                              <TaskMediaPlayers attachments={comment.attachments} />
                            )}
                          </div>
                        </div>
                        {isOwnMessage && (
                          <PersonAvatar
                            className={styles['aside-person-avatar']}
                            size={28}
                            person={{ name: authorName, profileImage: authorProfileImage }}
                          />
                        )}
                      </article>
                    );
                  })}
                </div>
              ) : (
                <p className={styles['aside-muted']}>No comments yet.</p>
              )}
              {onAddComment && (
                <form className={styles['aside-comment-form']} onSubmit={handleCommentSubmit}>
                  <input
                    type="text"
                    aria-label="Add a comment"
                    maxLength={5000}
                    placeholder="Add a comment..."
                    value={commentDraft}
                    onChange={(event) => setCommentDraft(event.target.value)}
                  />
                  <button
                    type="submit"
                    aria-label={commentBusy ? 'Posting comment' : 'Post comment'}
                    title={commentBusy ? 'Posting comment' : 'Post comment'}
                    disabled={commentBusy}
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="1em"
                      height="1em"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <path
                        fill="none"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="2"
                        d="M9.912 12H4L2.023 4.135A.7.7 0 0 1 2 3.995c-.022-.721.772-1.221 1.46-.891L22 12L3.46 20.896c-.68.327-1.464-.159-1.46-.867a.7.7 0 0 1 .033-.186L3.5 15"
                      />
                    </svg>
                  </button>
                  <TaskMediaEditor
                    className="task-media-comment-actions"
                    label="Comment files"
                    maxAttachments={10}
                    attachments={commentAttachments}
                    onChange={setCommentAttachments}
                  />
                  {commentError && (
                    <p className={styles['aside-form-error']} role="alert">
                      {commentError}
                    </p>
                  )}
                </form>
              )}
            </section>
          )}

          {activeAsideTab === 'activities' && (
            <section className={styles['aside-tab-panel']} role="tabpanel">
              <div className={styles['aside-activity-list']}>
                {activityItems.map((item) => {
                  const commentMarker = ' commented: ';
                  const commentIndex = item.text.indexOf(commentMarker);
                  const isComment = commentIndex > 0;
                  return (
                    <article key={item.id} className={styles['aside-activity']}>
                      <span className={styles['aside-activity-dot']} aria-hidden="true" />
                      <div className={styles['aside-activity-content']}>
                        <p>
                          {isComment ? (
                            <>
                              <strong>{item.text.slice(0, commentIndex)}</strong>
                              {' commented: '}
                              {item.text.slice(commentIndex + commentMarker.length)}
                            </>
                          ) : (
                            item.text
                          )}
                        </p>
                        <time>{item.time}</time>
                      </div>
                    </article>
                  );
                })}
              </div>
              {activityItems.length >= 3 && (
                <button
                  type="button"
                  className={styles['aside-view-all']}
                  onClick={() => setShowAllActivity((previous) => !previous)}
                >
                  {showAllActivity ? 'Show less' : 'View all activity'}
                </button>
              )}
            </section>
          )}
        </div>
        {renderFilePreview()}
      </div>
    );
  }

  return (
    <div className={taskViewerClassName}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        disabled={fileBusy}
        aria-hidden="true"
        onChange={handleFileChange}
      />

      {error && (
        <div className={styles['state-banner']} role="alert">
          <span>{error}</span>
          {onRetry && (
            <button type="button" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      )}

      {task && (
        <>
          {/* Task navigation and actions */}
          <div className={styles['task-tabs-row']}>
            <nav className={styles['task-tabs-nav']} aria-label="Task sections">
              <button
                type="button"
                className={`${styles['task-tab-btn']} ${activeTab === 'overview' ? styles['is-active'] : ''
                  }`}
                onClick={() => setActiveTab('overview')}
              >
                <span>Overview</span>
              </button>
              <button
                type="button"
                className={`${styles['task-tab-btn']} ${activeTab === 'list' ? styles['is-active'] : ''
                  }`}
                onClick={() => setActiveTab('list')}
              >
                <ListIcon size={18} strokeWidth={2} />
                <span>List</span>
              </button>
              <button
                type="button"
                className={`${styles['task-tab-btn']} ${activeTab === 'board' ? styles['is-active'] : ''
                  }`}
                onClick={() => setActiveTab('board')}
              >
                <Kanban size={18} strokeWidth={2} />
                <span>Board</span>
              </button>
              <button
                type="button"
                className={`${styles['task-tab-btn']} ${activeTab === 'files' ? styles['is-active'] : ''
                  }`}
                onClick={() => setActiveTab('files')}
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24"><title>folder-1</title><g fill="none"><path d="M2 20h20V9.75H2zM9 3.5H2v6.25h20V6H11z" /><path stroke="currentColor" strokeWidth="2" d="M2 9.75V20h20V9.75m-20 0h20m-20 0V3.5h7L11 6h11v3.75" /></g></svg>
                <span>Files</span>
              </button>
            </nav>

            <div className={styles['task-tabs-actions']}>
              <span className={styles['task-tabs-divider']} aria-hidden="true" />
              <button
                type="button"
                className={`${styles['header-outline-btn']} ${styles['share-action-btn']}`}
                onClick={() => {
                  setShareCopied(true);
                  window.setTimeout(() => setShareCopied(false), 1800);
                }}
              >
                <svg
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="m20 12l-6.4-7v3.5C10.4 8.5 4 10.6 4 19c0-1.167 1.92-3.5 9.6-3.5V19z"
                  />
                </svg>
                {shareCopied ? 'COPIED' : 'SHARE'}
              </button>

              <button
                type="button"
                className={`${styles['header-outline-btn']} ${styles['add-task-action']}`}
                onClick={() =>
                  window.dispatchEvent(new CustomEvent('collab-open-project-sticky-note'))
                }
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="1em"
                  height="1em"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <title>sticky-notes-sharp</title>
                  <g
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="square"
                    strokeMiterlimit="2"
                    strokeWidth="1.5"
                  >
                    <path d="M16.25 7.75h5v13.5H7.75v-5" />
                    <path d="M4.75 2.75h11.5v9l-4.5 4.5h-9V2.75z" />
                    <path d="M11.75 16.25v-4.5h4.5ZM6.25 7h6.5m-6.5 3.25h4" />
                  </g>
                </svg>
                Add Sticky Note
              </button>

              {activeTab === 'files' && isProjectOwner && onUploadAttachment && (
                <button
                  type="button"
                  className={`${styles['header-outline-btn']} ${styles['upload-file-header-btn']}`}
                  disabled={fileBusy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <span className={styles['header-upload-icon']} aria-hidden="true">
                    <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" focusable="false">
                      <path fill="currentColor" fillRule="evenodd" d="M12 2a6 6 0 0 0-5.476 3.545a23 23 0 0 1-.207.452l-.02.001C6.233 6 6.146 6 6 6a4 4 0 1 0 0 8h.172l2-2H6a2 2 0 1 1 0-4h.064c.208 0 .45.001.65-.04a1.9 1.9 0 0 0 .7-.27c.241-.156.407-.35.533-.527a2.4 2.4 0 0 0 .201-.36q.08-.167.196-.428l.004-.01a4.001 4.001 0 0 1 7.304 0l.005.01q.115.26.195.428c.046.097.114.238.201.36c.126.176.291.371.533.528c.242.156.487.227.7.27c.2.04.442.04.65.04L18 8a2 2 0 1 1 0 4h-2.172l2 2H18a4 4 0 0 0 0-8c-.146 0-.233 0-.297-.002h-.02l-.025-.053a24 24 0 0 1-.182-.4A6 6 0 0 0 12 2m5.702 4.034" clipRule="evenodd" />
                      <path fill="currentColor" d="m12 12l-.707-.707l.707-.707l.707.707zm1 9a1 1 0 1 1-2 0zm-5.707-5.707l4-4l1.414 1.414l-4 4zm5.414-4l4 4l-1.414 1.414l-4-4zM13 12v9h-2v-9z" />
                    </svg>
                    <span className={styles['header-upload-plus']}>+</span>
                  </span>
                  <span>Upload a File</span>
                </button>
              )}

              {activeTab === 'board' && isProjectOwner && onAddTask && (
                <button
                  type="button"
                  className={`${styles['header-outline-btn']} ${styles['add-task-action']}`}
                  onClick={onAddTask}
                >
                  <Plus size={16} strokeWidth={2} />
                  Add Task
                </button>
              )}


              {onClose && (
                <button
                  type="button"
                  className={styles['header-close-btn']}
                  aria-label="Close task viewer"
                  onClick={onClose}
                >
                  <X size={16} strokeWidth={2} />
                </button>
              )}
            </div>
          </div>

          {/* 3 Quick Action Cards Row (Overview tab) */}
          {activeTab === 'overview' && isProjectOwner && (
            <div className={styles['quick-actions-grid']}>
              {onAddTask && (
                <button
                  type="button"
                  className={styles['quick-action-card']}
                  onClick={onAddTask}
                >
                  <span className={styles['quick-action-icon-box']} aria-hidden="true">
                    <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" focusable="false">
                      <g fill="none" stroke="currentColor" strokeLinecap="square" strokeMiterlimit="3.5" strokeWidth="1.5">
                        <path d="M3 11a2 2 0 0 1 2-2h3.5l2 2H19a2 2 0 0 1 2 2v6.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
                        <path d="m6 9l-.75-4.5l5-.75L11 11m3 0l.75-8l5 .75L19 11" />
                      </g>
                    </svg>
                    <span className={styles['quick-action-plus-badge']}>+</span>
                  </span>
                  <span className={styles['quick-action-text']}>
                    <span className={styles['quick-action-title']}>Create Task</span>
                    <span className={styles['quick-action-subtitle']}>
                      Add a new task to this project
                    </span>
                  </span>
                </button>
              )}

              {onAssignTeamMember && (
                <button
                  type="button"
                  className={styles['quick-action-card']}
                  onClick={onAssignTeamMember}
                >
                  <span
                    className={`${styles['quick-action-icon-box']} ${styles['assign-team-icon-box']}`}
                    aria-hidden="true"
                  >
                    <svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 24 24" focusable="false">
                      <path fill="currentColor" d="M9.175 10.825Q8 9.65 8 8t1.175-2.825T12 4t2.825 1.175T16 8t-1.175 2.825T12 12t-2.825-1.175M4 20v-2.8q0-.85.438-1.562T5.6 14.55q1.55-.775 3.15-1.162T12 13t3.25.388t3.15 1.162q.725.375 1.163 1.088T20 17.2V20z" />
                    </svg>
                    <span className={styles['quick-action-plus-badge']}>+</span>
                  </span>
                  <span className={styles['quick-action-text']}>
                    <span className={styles['quick-action-title']}>Assign Team Member</span>
                    <span className={styles['quick-action-subtitle']}>
                      Organize assignees to this task
                    </span>
                  </span>
                </button>
              )}

              {isProjectOwner && onUploadAttachment && (
                <button
                  type="button"
                  className={styles['quick-action-card']}
                  disabled={fileBusy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <span className={styles['quick-action-icon-box']} aria-hidden="true">
                    <svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="0 0 24 24" focusable="false">
                      <path fill="currentColor" fillRule="evenodd" d="M12 2a6 6 0 0 0-5.476 3.545a23 23 0 0 1-.207.452l-.02.001C6.233 6 6.146 6 6 6a4 4 0 1 0 0 8h.172l2-2H6a2 2 0 1 1 0-4h.064c.208 0 .45.001.65-.04a1.9 1.9 0 0 0 .7-.27c.241-.156.407-.35.533-.527a2.4 2.4 0 0 0 .201-.36q.08-.167.196-.428l.004-.01a4.001 4.001 0 0 1 7.304 0l.005.01q.115.26.195.428c.046.097.114.238.201.36c.126.176.291.371.533.528c.242.156.487.227.7.27c.2.04.442.04.65.04L18 8a2 2 0 1 1 0 4h-2.172l2 2H18a4 4 0 0 0 0-8c-.146 0-.233 0-.297-.002h-.02l-.025-.053a24 24 0 0 1-.182-.4A6 6 0 0 0 12 2m5.702 4.034" clipRule="evenodd" />
                      <path fill="currentColor" d="m12 12l-.707-.707l.707-.707l.707.707zm1 9a1 1 0 1 1-2 0zm-5.707-5.707l4-4l1.414 1.414l-4 4zm5.414-4l4 4l-1.414 1.414l-4-4zM13 12v9h-2v-9z" />
                    </svg>
                    <span className={styles['quick-action-plus-badge']}>+</span>
                  </span>
                  <span className={styles['quick-action-text']}>
                    <span className={styles['quick-action-title']}>Upload a File</span>
                    <span className={styles['quick-action-subtitle']}>
                      Upload file to this task
                    </span>
                  </span>
                </button>
              )}
            </div>
          )}

          {/* OVERVIEW TAB */}
          {activeTab === 'overview' && (
            <div className={styles['overview-split-grid']}>
              <div className={styles['overview-left-col']}>
                <section aria-labelledby="task-desc-heading">
                  <h2 id="task-desc-heading" className={styles['section-title']}>
                    Task Descriptions
                  </h2>
                  <p className={styles['description-text']}>
                    {task.description ||
                      'Provides a clear overview of the task purpose, scope, objectives, and key deliverables so all stakeholders stay aligned.'}
                  </p>
                  {(project?.name || task.sprint || (task.tags && task.tags.length > 0)) && (
                    <div className={styles['description-meta-line']}>
                      {project?.name && <span>{project.name}</span>}
                      {task.sprint && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{task.sprint}</span>
                        </>
                      )}
                      {task.tags && task.tags.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{task.tags.join(' · ')}</span>
                        </>
                      )}
                    </div>
                  )}
                </section>

                <hr className={styles['section-divider']} />

                <section aria-labelledby="task-subtasks-heading">
                  <h2 id="task-subtasks-heading" className={styles['section-title']}>
                    Subtasks &amp; Deliverables
                  </h2>

                  <div className={styles['tasks-table']}>
                    <div className={styles['tasks-head']}>
                      <span>Name</span>
                      <span>Assignee</span>
                      <span>Due Date</span>
                      <span>Action</span>
                    </div>

                    {subtasks.length === 0 && (
                      <div className={styles['tasks-row']}>
                        <div className={styles['task-name-cell']}>
                          <span className={styles['task-row-title']}>
                            No subtasks added yet
                          </span>
                        </div>
                        <div className={styles['task-assignee-cell']} />
                        <div className={styles['task-date-cell']} />
                        <div className={styles['task-more-cell']} />
                      </div>
                    )}

                    {subtasks.map((sub) => {
                      const subPeople = sub.assignees || [];
                      const parentTaskId = String(task.taskId || task.task_id || task.id);
                      const taskCard =
                        boardItems.find((item) => item.id === sub.id) ||
                        boardItems.find(
                          (item) =>
                            item.title.trim().toLowerCase() ===
                            sub.title.trim().toLowerCase()
                        ) ||
                        boardItems.find((item) => item.id === parentTaskId);
                      const displayedStatus =
                        sub.done || taskCard?.status === 'Done'
                          ? 'Done'
                          : taskCard?.status === 'In Progress'
                            ? 'In progress'
                            : taskCard && taskCard.status !== 'To do'
                              ? taskCard.status
                              : null;
                      const isStarting = taskCard?.id === startingCardId;
                      return (
                        <div key={sub.id} className={styles['tasks-row']}>
                          <div className={styles['task-name-cell']}>
                            <button
                              type="button"
                              className={`${styles['task-circle-btn']} ${sub.done ? styles['is-done'] : ''
                                }`}
                              aria-label={
                                sub.done ? `Mark ${sub.title} incomplete` : `Mark ${sub.title} done`
                              }
                              onClick={() => onToggleSubtask?.(task.id, sub.id)}
                            >
                              {sub.done && <Check size={11} strokeWidth={2.5} />}
                            </button>
                            <span
                              className={`${styles['task-row-title']} ${sub.done ? styles['is-done'] : ''
                                }`}
                            >
                              {sub.title}
                            </span>
                          </div>

                          <div className={styles['task-assignee-cell']}>
                            {subPeople.length > 0 ? (
                              <div className={styles['task-avatars-mini']}>
                                {subPeople.slice(0, 3).map((person, idx) => (
                                  <span
                                    key={person.uid || person.email || `${person.name}-${idx}`}
                                    className={styles['task-avatar-mini-item']}
                                  >
                                    <PersonAvatar person={person} />
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <button
                                type="button"
                                className={styles['task-placeholder-action']}
                              >
                                <UserPlus size={13} strokeWidth={1.8} />
                                <span>Assign</span>
                              </button>
                            )}
                          </div>

                          <div className={styles['task-date-cell']}>
                            {sub.due ? (
                              <span>{sub.due}</span>
                            ) : (
                              <span className={styles['card-meta-empty']}>No due date</span>
                            )}
                          </div>

                          <div className={styles['task-more-cell']}>
                            <button
                              type="button"
                              className={styles['start-subtask-btn']}
                              disabled={
                                !taskCard ||
                                !isAssignedToCurrentUser(taskCard) ||
                                isStarting ||
                                displayedStatus === 'Done' ||
                                displayedStatus === 'In progress'
                              }
                              title={
                                !taskCard
                                  ? `No matching board task for ${sub.title}`
                                  : !isAssignedToCurrentUser(taskCard)
                                    ? 'Only the assigned user can change this task status'
                                    : undefined
                              }
                              onClick={async () => {
                                if (!taskCard) return;
                                setStartingCardId(taskCard.id);
                                try {
                                  await moveBoardCard(taskCard.id, 'In Progress');
                                } finally {
                                  setStartingCardId(null);
                                }
                              }}
                            >
                              {isStarting ? (
                                <>
                                  <LoaderCircle
                                    className={styles['start-subtask-spinner']}
                                    size={13}
                                    aria-hidden="true"
                                  />
                                  <span>Starting…</span>
                                </>
                              ) : (
                                displayedStatus || 'Start task'
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                </section>
              </div>

              {/* Right Column */}
              <aside className={styles['overview-right-col']} aria-label="Task Summary">
                <h2 className={`${styles['section-title']} ${styles['summary-heading']} ${styles['summary-section-heading']}`}>Summary</h2>

                <div className={styles['summary-gradient-border']}>
                  <div className={styles['summary-status-card']}>
                    <div className={styles['summary-status-body']}>
                    <h3 className={`${styles['summary-status-title']} ${styles['summary-heading']}`}>{summaryHeadline}</h3>
                    <p className={styles['summary-status-copy']}>
                      This task focuses on delivering clear milestones within{' '}
                      {project?.name || 'the project'}.
                    </p>
                    <p className={styles['summary-status-note']}>
                      Carefully planned to achieve success.
                    </p>

                    <dl className={styles['summary-meta-grid']}>
                      <div className={styles['summary-meta-item']}>
                        <dt>Status</dt>
                        <dd>{task.status || '—'}</dd>
                      </div>
                      <div className={styles['summary-meta-item']}>
                        <dt>Priority</dt>
                        <dd style={{ textTransform: 'capitalize' }}>{task.priority || '—'}</dd>
                      </div>
                      <div className={styles['summary-meta-item']}>
                        <dt>Start Date</dt>
                        <dd>{formatDate(task.startDate || task.start_date)}</dd>
                      </div>
                      <div className={styles['summary-meta-item']}>
                        <dt>Due Date</dt>
                        <dd>{task.due || formatDate(task.due_date)}</dd>
                      </div>
                      <div className={styles['summary-meta-item']}>
                        <dt>Category</dt>
                        <dd>{task.category || task.tag || '—'}</dd>
                      </div>
                      <div className={styles['summary-meta-item']}>
                        <dt>Sprint</dt>
                        <dd>{task.sprint || '—'}</dd>
                      </div>
                    </dl>

                    <div className={styles['summary-owner-row']}>
                      <PersonAvatar person={ownerPerson} />
                      <div className={styles['summary-owner-meta']}>
                        <strong>{ownerPerson.name}</strong>
                        <span>{ownerPerson.role || 'Task Owner'}</span>
                      </div>
                    </div>
                  </div>
                </div>
                </div>

                <div className={styles['recent-activity-card']}>
                  <h3 className={`${styles['recent-activity-title']} ${styles['summary-heading']}`}>Recent Activity</h3>
                  <div className={styles['activity-timeline']}>
                    {activityItems.map((item) => (
                      <div key={item.id} className={styles['activity-item']}>
                        <span className={styles['activity-check-dot']} aria-hidden="true">
                          <Check size={11} strokeWidth={2.6} />
                        </span>
                        <span className={styles['activity-text']}>
                          <strong>{item.text}</strong>
                          <span className={styles['activity-time']}>· {item.time}</span>
                        </span>
                      </div>
                    ))}
                  </div>

                  <button
                    type="button"
                    className={styles['recent-activity-view-all-button']}
                    onClick={() => setShowAllActivity((prev) => !prev)}
                  >
                    {showAllActivity ? 'Show Less' : 'View All'}
                  </button>

                  {onAddComment && (
                    <form className={styles['comment-composer']} onSubmit={handleCommentSubmit}>
                      <input
                        type="text"
                        className={styles['comment-input']}
                        placeholder="Add a comment..."
                        value={commentDraft}
                        onChange={(e) => setCommentDraft(e.target.value)}
                      />
                      <button type="submit" className={styles['comment-submit']}>
                        Post
                      </button>
                    </form>
                  )}
                </div>
              </aside>
            </div>
          )}

          {/* LIST TAB */}
          {activeTab === 'list' && (
            <>
              {renderBoardToolbar()}
              {creatingInColumn && (
                <form
                  className={styles['inline-new-card']}
                  style={{ maxWidth: 420, marginBottom: 16 }}
                  onSubmit={handleCreateBoardCard}
                >
                  <input
                    type="text"
                    placeholder={`New task in ${creatingInColumn}...`}
                    value={newCardTitle}
                    autoFocus
                    onChange={(e) => setNewCardTitle(e.target.value)}
                  />
                  <div className={styles['inline-new-card-actions']}>
                    <select
                      value={newCardPriority}
                      onChange={(e) =>
                        setNewCardPriority(e.target.value as TaskPriority)
                      }
                    >
                      <option value="none">No Priority</option>
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                      <option value="urgent">Urgent</option>
                    </select>
                    <button type="submit" className={styles['inline-subtask-save']}>
                      Add
                    </button>
                    <button
                      type="button"
                      className={styles['inline-subtask-cancel']}
                      onClick={() => setCreatingInColumn(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <div className={styles['list-view-card']}>
                <table className={styles['list-table']}>
                  <thead>
                    <tr>
                      <th style={{ width: 42 }}>Done</th>
                      <th>Task Name</th>
                      <th>Status</th>
                      <th>Assignee</th>
                      <th>Due Date</th>
                      <th>Priority</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredBoardItems.length === 0 ? (
                      <tr>
                        <td colSpan={6}>
                          <div className={styles['empty-board-notice']}>
                            No tasks match the active filters. Adjust or reset the filters.
                          </div>
                        </td>
                      </tr>
                    ) : (
                      filteredBoardItems.map((item) => {
                        const isCompleted =
                          item.status === 'Done';
                        const canMoveItem = isAssignedToCurrentUser(item);
                        const colCfg = BOARD_COLUMNS.find((c) => c.status === item.status);

                        return (
                          <tr key={item.id}>
                            <td>
                              <button
                                type="button"
                                className={`${styles['task-circle-btn']} ${isCompleted ? styles['is-done'] : ''
                                  } ${!canMoveItem ? styles['is-disabled'] : ''
                                  }`}
                                aria-label={`Toggle ${item.title}`}
                                aria-disabled={!canMoveItem}
                                title={
                                  canMoveItem
                                    ? `Toggle ${item.title}`
                                    : 'Only the assigned user can move this task'
                                }
                                disabled={!canMoveItem}
                                onClick={() =>
                                  moveBoardCard(item.id, isCompleted ? 'To do' : 'Done')
                                }
                              >
                                {isCompleted && <Check size={11} strokeWidth={2.5} />}
                              </button>
                            </td>
                            <td>
                              <span
                                className={`${styles['task-row-title']} ${isCompleted ? styles['is-done'] : ''
                                  }`}
                              >
                                {item.title}
                              </span>
                            </td>
                            <td>
                              <span
                                className={`${styles['col-status-pill']} ${styles[colCfg?.toneClass || 'tone-pending']
                                  }`}
                              >
                                {renderColumnStatusIcon(item.status)}
                                <span>{item.status}</span>
                              </span>
                            </td>
                            <td>
                              {item.assignees.length > 0 ? (
                                <div className={styles['card-avatar-row']}>
                                  {item.assignees.slice(0, 3).map((person, idx) => (
                                    <span
                                      key={`${item.id}-${person.name}-${idx}`}
                                      className={styles['card-avatar-item']}
                                    >
                                      <PersonAvatar person={person} />
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <span className={styles['card-meta-empty']}>Unassigned</span>
                              )}
                            </td>
                            <td>
                              <span className={styles['card-date-text']}>
                                {item.due || '—'}
                              </span>
                              {item.overdue && (
                                <span className={styles['card-overdue-text']}> Overdue</span>
                              )}
                            </td>
                            <td>
                              <div className={styles['priority-inline']}>
                                {renderPriorityFlag(item.priority)}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {/* BOARD TAB (matches Board screenshot) */}
          {activeTab === 'board' && (
            <>
              {renderBoardToolbar()}

              <div className={styles['board-columns-grid']}>
                {BOARD_COLUMNS.map((col) => {
                  const colCards = filteredBoardItems.filter((c) => c.status === col.status);
                  const isDragOver = dragOverColumn === col.status;

                  return (
                    <div
                      key={col.status}
                      className={`${styles['board-column']} ${isDragOver ? styles['is-drag-over'] : ''
                        }`}
                      onDragOver={(e) => {
                        e.preventDefault();
                        if (dragOverColumn !== col.status) setDragOverColumn(col.status);
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                          setDragOverColumn((prev) => (prev === col.status ? null : prev));
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        setDragOverColumn(null);
                        const cardId = e.dataTransfer.getData('text/plain');
                        if (cardId) moveBoardCard(cardId, col.status);
                        setDraggingCardId(null);
                      }}
                    >
                      <div
                        className={`${styles['board-column-header']} ${styles[col.toneClass]}`}
                      >
                        <span
                          className={`${styles['col-status-pill']} ${styles[col.toneClass]}`}
                        >
                          {renderColumnStatusIcon(col.status)}
                          <span>{col.status}</span>
                        </span>

                        <div className={styles['col-header-actions']}>
                          <button
                            type="button"
                            className={styles['col-icon-btn']}
                            aria-label={`${col.status} column options`}
                            onClick={() =>
                              setStatusFilter((prev) => (prev === col.status ? 'all' : col.status))
                            }
                          >
                            <MoreHorizontal size={15} strokeWidth={2} />
                          </button>
                          <button
                            type="button"
                            className={styles['col-icon-btn']}
                            aria-label={`Add task to ${col.status}`}
                            onClick={() => {
                              setCreatingInColumn(col.status);
                              setNewCardTitle('');
                            }}
                          >
                            <Plus size={15} strokeWidth={2} />
                          </button>
                        </div>
                      </div>

                      {creatingInColumn === col.status && (
                        <form className={styles['inline-new-card']} onSubmit={handleCreateBoardCard}>
                          <input
                            type="text"
                            placeholder={`Task title in ${col.status}...`}
                            value={newCardTitle}
                            autoFocus
                            onChange={(e) => setNewCardTitle(e.target.value)}
                          />
                          <div className={styles['inline-new-card-actions']}>
                            <select
                              value={newCardPriority}
                              onChange={(e) =>
                                setNewCardPriority(e.target.value as TaskPriority)
                              }
                            >
                              <option value="none">No Priority</option>
                              <option value="low">Low</option>
                              <option value="medium">Medium</option>
                              <option value="high">High</option>
                              <option value="urgent">Urgent</option>
                            </select>
                            <button type="submit" className={styles['inline-subtask-save']}>
                              Add
                            </button>
                            <button
                              type="button"
                              className={styles['inline-subtask-cancel']}
                              onClick={() => setCreatingInColumn(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}

                      <div className={styles['board-card-list']}>
                        {colCards.map((card) => {
                          const isCompleted = card.status === 'Done';
                          const isMenuOpen = openCardMenuId === card.id;
                          const canMoveCard = isAssignedToCurrentUser(card);
                          const cardColumn = BOARD_COLUMNS.find(
                            (column) => column.status === card.status
                          );

                          return (
                            <article
                              key={card.id}
                              draggable={canMoveCard}
                              role={onOpenBoardTask ? 'button' : undefined}
                              tabIndex={onOpenBoardTask ? 0 : undefined}
                              className={`${styles['board-card']} ${isCompleted ? styles['is-completed'] : ''} ${onOpenBoardTask ? styles['is-clickable'] : ''} ${!canMoveCard ? styles['is-not-draggable'] : ''} ${draggingCardId === card.id ? styles['is-dragging'] : ''
                                }`}
                              onClick={() => onOpenBoardTask?.(card.id)}
                              onKeyDown={(e) => {
                                if (
                                  onOpenBoardTask &&
                                  e.target === e.currentTarget &&
                                  (e.key === 'Enter' || e.key === ' ')
                                ) {
                                  e.preventDefault();
                                  onOpenBoardTask(card.id);
                                }
                              }}
                              onDragStart={(e) => {
                                if (!canMoveCard) {
                                  e.preventDefault();
                                  return;
                                }
                                e.dataTransfer.setData('text/plain', card.id);
                                e.dataTransfer.effectAllowed = 'move';
                                setDraggingCardId(card.id);
                              }}
                              onDragEnd={() => {
                                setDraggingCardId(null);
                                setDragOverColumn(null);
                              }}
                            >
                              <div className={styles['board-card-top']}>
                                <div className={styles['board-card-identity']}>
                                  <span
                                    className={`${styles['board-card-status']} ${styles[cardColumn?.toneClass || 'tone-pending']}`}
                                  >
                                    {isCompleted && <Check size={10} strokeWidth={2.5} />}
                                    {card.status}
                                  </span>
                                </div>
                                <div className={styles['board-card-right']}>
                                  {card.priority && card.priority !== 'none' && (
                                    <span className={styles['board-card-priority']}>
                                      {renderPriorityFlag(card.priority)}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    className={styles['card-more-btn']}
                                    aria-label={`Actions for ${card.title}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setOpenCardMenuId((prev) =>
                                        prev === card.id ? null : card.id
                                      );
                                    }}
                                  >
                                    <MoreHorizontal size={15} strokeWidth={2} />
                                  </button>

                                  {isMenuOpen && (
                                    <div
                                      className={styles['card-action-menu']}
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {BOARD_COLUMNS.map((opt) => (
                                        <button
                                          key={opt.status}
                                          type="button"
                                          className={`${styles['card-action-option']} ${card.status === opt.status ? styles['is-current'] : ''
                                            }`}
                                          disabled={!canMoveCard || card.status === opt.status}
                                          title={
                                            canMoveCard
                                              ? undefined
                                              : 'Only the assigned user can move this task'
                                          }
                                          onClick={() => {
                                            moveBoardCard(card.id, opt.status);
                                            setOpenCardMenuId(null);
                                          }}
                                        >
                                          Move to {opt.status}
                                        </button>
                                      ))}
                                      <button
                                        type="button"
                                        className={`${styles['card-action-option']} ${styles['is-danger']}`}
                                        onClick={() => {
                                          deleteBoardCard(card.id);
                                          setOpenCardMenuId(null);
                                        }}
                                      >
                                        Remove card
                                      </button>
                                    </div>
                                  )}
                                </div>
                              </div>

                              <h4 className={styles['board-card-title']} title={card.title}>
                                {card.title}
                              </h4>
                              {card.description?.trim() && (
                                <p className={styles['board-card-description']}>
                                  {card.description.trim()}
                                </p>
                              )}

                              {(card.startDate || card.dueDateKey || card.due) && (
                                <div className={styles['board-card-dates']}>
                                  <div className={styles['board-card-date-labels']}>
                                    <span>{card.startDate ? formatDate(card.startDate) : '—'}</span>
                                    <span>
                                      {card.dueDateKey
                                        ? formatDate(card.dueDateKey)
                                        : card.due || 'Due date'}
                                    </span>
                                  </div>
                                  <div className={styles['board-card-timeline']} aria-hidden="true">
                                    <span />
                                    <span />
                                  </div>
                                  {card.overdue && (
                                    <span className={styles['card-overdue-text']}>Overdue</span>
                                  )}
                                </div>
                              )}

                              <div className={styles['board-card-footer']}>
                                {card.assignees.length > 0 ? (
                                  <div className={styles['board-card-assignee']}>
                                    <PersonAvatar person={card.assignees[0]} size={24} />
                                    <span className={styles['board-card-assignee-copy']}>
                                      <strong>
                                        {card.assignees[0].name ||
                                          card.assignees[0].email ||
                                          'Project member'}
                                      </strong>
                                      <small>
                                        {card.category ||
                                          card.assignees[0].role ||
                                          'Assignee'}
                                      </small>
                                    </span>
                                    {card.assignees.length > 1 && (
                                      <span className={styles['board-card-assignee-count']}>
                                        +{card.assignees.length - 1}
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className={styles['card-meta-empty']}>Unassigned</span>
                                )}
                                <span className={styles['board-card-open-mark']} aria-hidden="true">
                                  <ChevronRight size={17} />
                                </span>
                              </div>
                            </article>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {/* FILES TAB */}
          {activeTab === 'files' && (
            <section
              className={`${styles['tab-panel-card']} ${styles['files-deliverables-panel']}`}
              aria-label="Task Attachments"
            >
              <div className={styles['tab-panel-header']}>
                <div>
                  <div className={styles['files-panel-heading']}>
                    <h2 className={styles['section-title']}>Files &amp; Deliverables</h2>
                    <span className={styles['files-count-badge']}>
                      {attachments.length} {attachments.length === 1 ? 'file' : 'files'}
                    </span>
                  </div>
                  <p className={styles['description-text']}>
                    Specifications, design files, and deliverables attached to {task.title}.
                  </p>
                </div>
              </div>

              <div className={styles['files-list']}>
                {fileError && (
                  <p className={styles['file-action-error']} role="alert">
                    {fileError}
                  </p>
                )}
                {attachments.length === 0 ? (
                  <div className={styles['file-row']}>
                    <div className={styles['file-row-left']}>
                      <span className={styles['file-row-icon']}>
                        <FileText size={17} />
                      </span>
                      <div className={styles['file-row-meta']}>
                        <strong>No files attached yet</strong>
                        <small>
                          {isProjectOwner
                            ? 'Click “Upload a File” to attach assets to this task.'
                            : 'The project owner can attach assets to this task.'}
                        </small>
                      </div>
                    </div>
                  </div>
                ) : (
                  attachments.map((file, index) => {
                    const fileName = String(file.name || file.fileName || 'Untitled file');
                    const mimeType = String(file.mimeType || file.mime_type || file.type || '');
                    const extension = fileName.match(/\.([^.]+)$/)?.[1]?.toUpperCase();
                    const size =
                      typeof file.size === 'number'
                        ? formatFileSize(file.size)
                        : String(file.size || 'Size unavailable');
                    const mimeLabel = mimeType.includes('/')
                      ? mimeType.split('/').pop()?.toUpperCase()
                      : undefined;
                    const fileType = extension || mimeLabel || 'FILE';

                    return (
                      <div key={file.id || `${fileName}-${index}`} className={styles['file-row']}>
                        <div className={styles['file-row-left']}>
                          <span className={styles['file-row-icon']} aria-hidden="true">
                            <FileTypeIcon fileName={fileName} mimeType={mimeType} size={22} />
                          </span>
                          <div className={styles['file-row-meta']}>
                            <strong title={fileName}>{fileName}</strong>
                            <span className={styles['file-row-details']}>
                              <span className={styles['file-type-label']}>{fileType}</span>
                              <span>{size}</span>
                            </span>
                            <small>
                              Uploaded by{' '}
                              {file.uploadedBy ||
                                (file.uploadedByFirebaseUid === currentUserUid
                                  ? 'You'
                                  : 'Team member')}
                              {file.uploadedAt
                                ? ` · ${formatActivityTime(file.uploadedAt)}`
                                : ''}
                            </small>
                          </div>
                        </div>
                        <div className={styles['file-row-actions']}>
                          <button
                            type="button"
                            onClick={() => void handlePreviewFile(file)}
                            disabled={fileBusy}
                            aria-label={`View ${fileName}`}
                          >
                            <Eye size={14} />
                            <span>View</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDownloadFile(file)}
                            disabled={fileBusy}
                            aria-label={`Download ${fileName}`}
                          >
                            <Download size={14} />
                            <span>Download</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRemoveFileForMe(file)}
                            disabled={fileBusy}
                            aria-label={`Remove ${fileName} from your files`}
                          >
                            <Trash2 size={14} />
                            <span>Remove for me</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              {renderFilePreview()}
            </section>
          )}
        </>
      )}
    </div>
  );
};

import type {
  Project as DashboardProject,
  ProjectMember,
  TaskComment as DashboardTaskComment,
  TaskItem as DashboardTaskItem,
  TaskPriority as DashboardTaskPriority,
  TaskStatus as DashboardTaskStatus
} from './dashboard';

export type Project = DashboardProject;
export type { ProjectMember };
export type TaskComment = DashboardTaskComment;
export type TaskStatus = DashboardTaskStatus;
export type TaskPriority = DashboardTaskPriority;

export interface TaskAttachment {
  id?: string;
  name?: string;
  fileName?: string;
  mediaType?: string;
  mimeType?: string;
  type?: string;
  data?: string;
  attachmentIndex?: number;
  attachmentSource?: 'description' | 'submission' | 'sprint';
  sprintId?: string;
  taskId?: string;
  size?: string | number;
  uploadedBy?: string;
  uploadedByFirebaseUid?: string;
  uploadedAt?: string;
  kind?: string;
  [key: string]: unknown;
}

export interface TaskSubtask {
  id: string;
  title: string;
  done?: boolean;
  due?: string;
  assignees?: ProjectMember[];
}

export type BoardColumnStatus = 'To do' | 'In Progress' | 'Pending' | 'Done' | 'Launched';

export interface BoardCardItem {
  id: string;
  title: string;
  description?: string;
  category?: string;
  status: BoardColumnStatus;
  assignees: ProjectMember[];
  assignedUserUids?: string[];
  startDate?: string;
  due?: string;
  dueDateKey?: string;
  priority?: TaskPriority;
  progress?: number;
  overdue?: boolean;
}

export interface TaskActivity {
  id: string;
  text: string;
  time: string;
}

export type TaskItem = DashboardTaskItem & {
  assignees?: ProjectMember[];
  owner?: ProjectMember;
  subtasks?: TaskSubtask[];
  activity?: TaskActivity[];
  boardItems?: BoardCardItem[];
};

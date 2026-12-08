import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Calendar as CalendarIcon,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Filter,
  Link2,
  Pencil,
  Pin,
  Plus,
  Trash2,
  Users,
  Video,
  X
} from 'lucide-react';
import { getAvatarSource, getUserInitials, useDashboard } from '../../context/DashboardContext';
import type { MeetingRecord, ProjectMember, ReminderRecord, TaskItem } from '../../types/dashboard';
import { api } from '../../services/api';
import { createCx } from '../../utils/cx';
import {
  getDateDayOffset,
  isValidDateKey,
  normalizeDateKey,
  parseLocalDate,
  toLocalDateKey
} from '../../utils/dateUtils';
import styles from './CalendarGrid.module.css';

const cx = createCx(styles);

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];

const SHORT_MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
];

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const COMPACT_WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

const STATUS_BADGE: Record<string, string> = {
  Done: 'Done',
  'In progress': 'In Progress',
  Blocked: 'Blocked',
  'To do': 'To Do',
  Backlog: 'Backlog'
};

type EventTone = 'peach' | 'rose' | 'teal' | 'sage' | 'indigo' | 'olive';
type CalendarFilterKey = 'all' | 'meetings' | 'pinned' | 'reminders';

interface CalendarTimelineEvent {
  id: string;
  kind: 'meeting' | 'reminder' | 'task';
  title: string;
  subtitle: string;
  dateKey: string;
  startMinutes: number;
  endMinutes: number;
  startLabel: string;
  endLabel: string;
  tone: EventTone;
  pinned?: boolean;
  isLive?: boolean;
  isEnded?: boolean;
  meeting?: MeetingRecord;
  reminder?: ReminderRecord;
  task?: TaskItem;
  attendees: ProjectMember[];
  hostName?: string;
}

const HOUR_ROW_HEIGHT = 92;

function formatHumanDateLabel(dateKey?: string | null): string {
  if (!isValidDateKey(dateKey)) return 'Not selected';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }).format(parseLocalDate(dateKey));
}

function parseTimeToMinutes(timeStr?: string | null, fallbackMinutes = 9 * 60): number {
  const raw = String(timeStr || '').trim();
  const match = raw.match(/^(\d{1,2}):(\d{2})/);
  if (!match) return fallbackMinutes;
  const h = Math.min(23, Math.max(0, Number(match[1])));
  const m = Math.min(59, Math.max(0, Number(match[2])));
  return h * 60 + m;
}

function formatHourAxisLabel(hour24: number): string {
  const normalized = ((hour24 % 24) + 24) % 24;
  const period = normalized >= 12 ? 'pm' : 'am';
  const hour12 = normalized % 12 === 0 ? 12 : normalized % 12;
  return `${String(hour12).padStart(2, '0')} ${period}`;
}

function formatTime12h(minutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, minutes));
  const h24 = Math.floor(clamped / 60);
  const m = clamped % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${period}`;
}

function formatTime24Short(minutes: number): string {
  const clamped = Math.max(0, Math.min(24 * 60 - 1, minutes));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function getSafeMeetingUrl(value?: string | null): string | null {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Monday-first 7-day week matching the reference UI (Mon, 06 .. Sun, 12).
 */
function getWeekDaysForDate(anchorDateKey: string): Array<{
  dateKey: string;
  dayNum: number;
  weekdayShort: string;
  isWeekend: boolean;
}> {
  const anchor = isValidDateKey(anchorDateKey) ? parseLocalDate(anchorDateKey) : new Date();
  const dayOfWeek = anchor.getDay();
  const diffFromMonday = (dayOfWeek + 6) % 7;
  const startOfWeek = new Date(
    anchor.getFullYear(),
    anchor.getMonth(),
    anchor.getDate() - diffFromMonday
  );

  return Array.from({ length: 7 }, (_, idx) => {
    const d = new Date(
      startOfWeek.getFullYear(),
      startOfWeek.getMonth(),
      startOfWeek.getDate() + idx
    );
    const dateKey = toLocalDateKey(d);
    return {
      dateKey,
      dayNum: d.getDate(),
      weekdayShort: WEEKDAY_NAMES[d.getDay()],
      isWeekend: d.getDay() === 0 || d.getDay() === 6
    };
  });
}

function getMonthGridDays(year: number, month: number) {
  const firstDay = new Date(year, month, 1);
  const startDayOfWeek = firstDay.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();
  const totalCells = Math.ceil((startDayOfWeek + daysInMonth) / 7) * 7;

  const cells: Array<{
    dayNum: number;
    dateKey: string;
    otherMonth: boolean;
  }> = [];

  for (let i = 0; i < totalCells; i++) {
    let dayNum: number;
    let cellMonth = month;
    let cellYear = year;
    let otherMonth = false;

    if (i < startDayOfWeek) {
      dayNum = prevMonthDays - startDayOfWeek + i + 1;
      cellMonth = month - 1;
      if (cellMonth < 0) {
        cellMonth = 11;
        cellYear--;
      }
      otherMonth = true;
    } else if (i >= startDayOfWeek + daysInMonth) {
      dayNum = i - (startDayOfWeek + daysInMonth) + 1;
      cellMonth = month + 1;
      if (cellMonth > 11) {
        cellMonth = 0;
        cellYear++;
      }
      otherMonth = true;
    } else {
      dayNum = i - startDayOfWeek + 1;
    }

    const dateKey = `${cellYear}-${String(cellMonth + 1).padStart(2, '0')}-${String(dayNum).padStart(
      2,
      '0'
    )}`;
    cells.push({ dayNum, dateKey, otherMonth });
  }

  return cells;
}

const TONE_CYCLE: EventTone[] = ['peach', 'teal', 'rose', 'sage', 'indigo', 'olive'];

function pickTone(seed: string, kind: 'meeting' | 'reminder' | 'task'): EventTone {
  if (kind === 'reminder') return 'olive';
  if (kind === 'task') return 'indigo';
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return TONE_CYCLE[Math.abs(hash) % TONE_CYCLE.length];
}

function formatIcsTimestamp(dateKey: string, minutes: number): string {
  const compactDate = dateKey.replace(/-/g, '');
  const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
  const mm = String(minutes % 60).padStart(2, '0');
  return `${compactDate}T${hh}${mm}00`;
}

function escapeIcsText(value: string): string {
  return String(value || '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

export const ActualCalendarGrid: React.FC = () => {
  const {
    currentUser,
    meetings,
    reminders,
    accessibleTasks,
    accessibleMembers,
    projects,
    setActiveModal,
    openMeteredMeetingModal,
    openTaskDetails,
    deleteProjectMeeting,
    showDashboardConfirmation,
    showDashboardToast,
    addAuditLog
  } = useDashboard();

  const [nowTick, setNowTick] = useState(() => new Date());
  const todayStr = toLocalDateKey(nowTick);

  const [selectedCalDate, setSelectedCalDate] = useState<string>(() => toLocalDateKey(new Date()));
  const [calViewMode, setCalViewMode] = useState<'week' | 'month'>('week');
  const [calFilter, setCalFilter] = useState<CalendarFilterKey>('all');
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [filterDropdownOpen, setFilterDropdownOpen] = useState(false);
  const [viewDropdownOpen, setViewDropdownOpen] = useState(false);
  const [newEventMenuOpen, setNewEventMenuOpen] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [popoverDayIndex, setPopoverDayIndex] = useState<number>(0);
  const [cancellingEventId, setCancellingEventId] = useState<string | null>(null);
  const [googleCalendarConnected, setGoogleCalendarConnected] = useState<boolean | null>(null);
  const [googleCalendarEmail, setGoogleCalendarEmail] = useState('');
  const [googleCalendarBusy, setGoogleCalendarBusy] = useState(false);
  const [googleCalendarBusyAction, setGoogleCalendarBusyAction] = useState<'connect' | 'sync' | null>(null);

  const cardRef = useRef<HTMLElement>(null);
  const timelineScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const interval = window.setInterval(() => setNowTick(new Date()), 60_000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    let active = true;
    const callbackResult = new URLSearchParams(window.location.search).get('googleCalendar');
    if (callbackResult) {
      if (callbackResult === 'connected') {
        showDashboardToast('Google Calendar connected.', 'success');
      } else {
        showDashboardToast('Google Calendar connection was not completed. Try again.', 'error');
      }
      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete('googleCalendar');
      window.history.replaceState({}, '', cleanUrl.toString());
    }

    api.get('/google/status')
      .then((response) => {
        if (!active) return;
        const status = response?.data || {};
        setGoogleCalendarConnected(Boolean(status.connected));
        setGoogleCalendarEmail(String(status.email || ''));
      })
      .catch(() => {
        if (active) setGoogleCalendarConnected(false);
      });
    return () => { active = false; };
  }, [currentUser?.uid, showDashboardToast]);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (!target.closest('[data-cal-menu="true"]')) {
        setMonthPickerOpen(false);
        setFilterDropdownOpen(false);
        setViewDropdownOpen(false);
        setNewEventMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMonthPickerOpen(false);
        setFilterDropdownOpen(false);
        setViewDropdownOpen(false);
        setNewEventMenuOpen(false);
        setSelectedEventId(null);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const anchorDate = useMemo(
    () => (isValidDateKey(selectedCalDate) ? parseLocalDate(selectedCalDate) : new Date()),
    [selectedCalDate]
  );
  const calMonth = anchorDate.getMonth();
  const calYear = anchorDate.getFullYear();

  const weekDays = useMemo(() => getWeekDaysForDate(selectedCalDate), [selectedCalDate]);
  const monthCells = useMemo(() => getMonthGridDays(calYear, calMonth), [calYear, calMonth]);

  const timelineEvents = useMemo<CalendarTimelineEvent[]>(() => {
    const list: CalendarTimelineEvent[] = [];
    const nowMs = nowTick.getTime();

    if (calFilter === 'all' || calFilter === 'meetings' || calFilter === 'pinned') {
      meetings.forEach((m) => {
        if (!m.date) return;
        if (calFilter === 'pinned' && !m.pinned) return;
        const startMins = parseTimeToMinutes(m.startTime || m.time, 9 * 60);
        let endMins = parseTimeToMinutes(m.endTime, startMins + 60);
        if (endMins <= startMins) endMins = Math.min(23 * 60 + 55, startMins + 55);
        const startDateObj = new Date(`${m.date}T${formatTime24Short(startMins)}:00`);
        const endDateObj = new Date(`${m.date}T${formatTime24Short(endMins)}:00`);
        const isLive = !m.isEnded && startDateObj.getTime() <= nowMs && endDateObj.getTime() >= nowMs;
        list.push({
          id: `meeting-${m.id}`,
          kind: 'meeting',
          title: m.title,
          subtitle: m.projectName ? `Meeting with ${m.projectName}` : 'Team meeting',
          dateKey: m.date,
          startMinutes: startMins,
          endMinutes: endMins,
          startLabel: formatTime12h(startMins),
          endLabel: formatTime12h(endMins),
          tone: m.pinned ? 'peach' : pickTone(m.id || m.title, 'meeting'),
          pinned: Boolean(m.pinned),
          isLive,
          isEnded: Boolean(m.isEnded),
          meeting: m,
          attendees: Array.isArray(m.attendees) ? m.attendees : [],
          hostName: m.hostName || m.host
        });
      });
    }

    if (calFilter === 'all' || calFilter === 'reminders') {
      reminders.forEach((r) => {
        if (!r.date) return;
        const startMins = parseTimeToMinutes(r.timeValue || r.time, 10 * 60);
        const endMins = Math.min(23 * 60 + 55, startMins + 50);
        list.push({
          id: `reminder-${r.id}`,
          kind: 'reminder',
          title: r.title,
          subtitle: r.projectName ? `Reminder · ${r.projectName}` : 'Calendar reminder',
          dateKey: r.date,
          startMinutes: startMins,
          endMinutes: endMins,
          startLabel: formatTime12h(startMins),
          endLabel: formatTime12h(endMins),
          tone: 'olive',
          reminder: r,
          attendees: []
        });
      });
    }

    if (calFilter === 'all') {
      accessibleTasks.forEach((t, idx) => {
        const dueKey = t.date || t.due_date;
        if (!dueKey || !isValidDateKey(dueKey)) return;
        const baseHour = 13 + (idx % 4);
        const startMins = baseHour * 60;
        const endMins = startMins + 55;
        list.push({
          id: `task-${t.id}`,
          kind: 'task',
          title: t.title,
          subtitle: `${t.project || 'Project'} · ${t.status}`,
          dateKey: dueKey,
          startMinutes: startMins,
          endMinutes: endMins,
          startLabel: formatTime12h(startMins),
          endLabel: formatTime12h(endMins),
          tone: t.status === 'Done' ? 'sage' : 'indigo',
          task: t,
          attendees: Array.isArray(t.sprintMembers) ? t.sprintMembers : []
        });
      });
    }

    return list;
  }, [accessibleTasks, calFilter, meetings, nowTick, reminders]);

  const weekDateKeys = useMemo(() => new Set(weekDays.map((d) => d.dateKey)), [weekDays]);

  const weekEvents = useMemo(
    () => timelineEvents.filter((ev) => weekDateKeys.has(ev.dateKey)),
    [timelineEvents, weekDateKeys]
  );

  const { startHour, endHour } = useMemo(() => {
    let minH = 8;
    let maxH = 17;
    weekEvents.forEach((ev) => {
      minH = Math.min(minH, Math.floor(ev.startMinutes / 60));
      maxH = Math.max(maxH, Math.ceil(ev.endMinutes / 60));
    });
    if (weekDateKeys.has(todayStr)) {
      const currentH = nowTick.getHours();
      minH = Math.min(minH, currentH);
      maxH = Math.max(maxH, currentH + 1);
    }
    return {
      startHour: Math.max(0, minH),
      endHour: Math.min(23, Math.max(minH + 5, maxH))
    };
  }, [nowTick, todayStr, weekDateKeys, weekEvents]);

  const hoursList = useMemo(() => {
    const list: number[] = [];
    for (let h = startHour; h <= endHour; h++) {
      list.push(h);
    }
    return list;
  }, [endHour, startHour]);

  useEffect(() => {
    if (calViewMode !== 'week' || !timelineScrollRef.current) return;
    let targetHour = startHour;
    if (weekEvents.length > 0) {
      const earliest = Math.min(...weekEvents.map((e) => Math.floor(e.startMinutes / 60)));
      targetHour = Math.max(startHour, earliest);
    } else if (weekDateKeys.has(todayStr)) {
      targetHour = Math.max(startHour, nowTick.getHours() - 1);
    }
    const offset = Math.max(0, (targetHour - startHour) * HOUR_ROW_HEIGHT - 12);
    timelineScrollRef.current.scrollTop = offset;
  }, [calViewMode, startHour, selectedCalDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedEvent = useMemo(
    () => timelineEvents.find((ev) => ev.id === selectedEventId) || null,
    [selectedEventId, timelineEvents]
  );

  const handleNavigate = (direction: -1 | 1) => {
    const base = isValidDateKey(selectedCalDate) ? parseLocalDate(selectedCalDate) : new Date();
    if (calViewMode === 'week') {
      base.setDate(base.getDate() + direction * 7);
    } else {
      base.setMonth(base.getMonth() + direction);
    }
    setSelectedCalDate(toLocalDateKey(base));
    setSelectedEventId(null);
  };

  const handleShiftYear = (direction: -1 | 1) => {
    const base = isValidDateKey(selectedCalDate) ? parseLocalDate(selectedCalDate) : new Date();
    base.setFullYear(base.getFullYear() + direction);
    setSelectedCalDate(toLocalDateKey(base));
    setSelectedEventId(null);
  };

  const handleSelectMonth = (monthIdx: number) => {
    const base = isValidDateKey(selectedCalDate) ? parseLocalDate(selectedCalDate) : new Date();
    base.setMonth(monthIdx);
    setSelectedCalDate(toLocalDateKey(base));
    setMonthPickerOpen(false);
    setSelectedEventId(null);
  };

  const handleGoToday = () => {
    setSelectedCalDate(toLocalDateKey(new Date()));
    setMonthPickerOpen(false);
    setSelectedEventId(null);
  };

  const handleOpenCreateModal = (action: 'schedule' | 'instant' | 'reminder') => {
    setNewEventMenuOpen(false);
    if (!projects.length) {
      showDashboardToast('Create or join a project first to schedule events.', 'info');
      setActiveModal({ type: 'createProject' });
      return;
    }
    if (action === 'reminder') {
      setActiveModal({ type: 'createReminder', defaultDate: selectedCalDate });
      return;
    }
    setActiveModal({
      type: 'scheduleMeeting',
      defaultDate: selectedCalDate,
      isInstant: action === 'instant'
    });
  };

  const buildTeamCalendarIcs = (): string | null => {
    if (!meetings.length && !reminders.length) {
      showDashboardToast(
        'No scheduled meetings or reminders to export yet. Create an event first.',
        'info'
      );
      return null;
    }

    const lines: string[] = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Collab Team Schedule//EN',
      'CALSCALE:GREGORIAN'
    ];

    meetings.forEach((m) => {
      if (!m.date) return;
      const startMins = parseTimeToMinutes(m.startTime || m.time, 9 * 60);
      const endMins = Math.max(startMins + 30, parseTimeToMinutes(m.endTime, startMins + 60));
      lines.push(
        'BEGIN:VEVENT',
        `UID:meeting-${m.id}@collab`,
        `DTSTART:${formatIcsTimestamp(m.date, startMins)}`,
        `DTEND:${formatIcsTimestamp(m.date, endMins)}`,
        `SUMMARY:${escapeIcsText(m.title)}`,
        `DESCRIPTION:${escapeIcsText(m.projectName ? `Meeting with ${m.projectName}` : 'Team meeting')}`,
        'END:VEVENT'
      );
    });

    reminders.forEach((r) => {
      if (!r.date) return;
      const startMins = parseTimeToMinutes(r.timeValue || r.time, 10 * 60);
      lines.push(
        'BEGIN:VEVENT',
        `UID:reminder-${r.id}@collab`,
        `DTSTART:${formatIcsTimestamp(r.date, startMins)}`,
        `DTEND:${formatIcsTimestamp(r.date, startMins + 30)}`,
        `SUMMARY:${escapeIcsText(r.title)}`,
        `DESCRIPTION:${escapeIcsText(r.projectName ? `Reminder · ${r.projectName}` : 'Reminder')}`,
        'END:VEVENT'
      );
    });

    lines.push('END:VCALENDAR');
    return lines.join('\r\n');
  };

  const downloadTeamCalendarIcs = (target: 'apple') => {
    const calendarIcs = buildTeamCalendarIcs();
    if (!calendarIcs) return;

    const blob = new Blob([calendarIcs], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'team-calendar.ics';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    if (target === 'apple') {
      showDashboardToast('Downloaded team-calendar.ics — open it to add meetings and reminders to Apple Calendar.', 'success');
    }
  };

  const handleAddToAppleCalendar = () => downloadTeamCalendarIcs('apple');
  const handleSyncGoogleCalendar = async () => {
    if (googleCalendarBusy) return;
    setGoogleCalendarBusy(true);
    try {
      if (!googleCalendarConnected) {
        setGoogleCalendarBusyAction('connect');
        const response = await api.get('/google/connect');
        const authorizationUrl = response?.data?.authorizationUrl;
        if (!authorizationUrl) throw new Error('Google authorization URL was not returned.');
        window.location.assign(authorizationUrl);
        return;
      }

      setGoogleCalendarBusyAction('sync');
      const response = await api.post('/google/sync', {});
      const stats = response?.data?.stats || {};
      const summary = `Google Calendar synced: ${stats.created || 0} added, ${stats.updated || 0} updated, ${stats.deleted || 0} removed.`;
      if (stats.failed) {
        showDashboardToast(`${summary} ${stats.failed} item(s) failed.`, 'warning');
      } else {
        showDashboardToast(summary, 'success');
      }
    } catch (error: any) {
      showDashboardToast(error?.message || 'Google Calendar sync failed.', 'error');
    } finally {
      setGoogleCalendarBusy(false);
      setGoogleCalendarBusyAction(null);
    }
  };

  const handleDisconnectGoogleCalendar = async () => {
    if (googleCalendarBusy) return;
    setGoogleCalendarBusy(true);
    try {
      await api.delete('/google/disconnect');
      setGoogleCalendarConnected(false);
      setGoogleCalendarEmail('');
      showDashboardToast('Google Calendar disconnected.', 'success');
    } catch (error: any) {
      showDashboardToast(error?.message || 'Google Calendar could not be disconnected.', 'error');
    } finally {
      setGoogleCalendarBusy(false);
    }
  };

  const handleShareMeetingLink = async (eventItem: CalendarTimelineEvent) => {
    const meetingUrl =
      getSafeMeetingUrl(eventItem.meeting?.meetingUrl || eventItem.meeting?.location) ||
      window.location.href;
    try {
      await navigator.clipboard.writeText(meetingUrl);
      showDashboardToast('Meeting link copied to clipboard.', 'success');
    } catch {
      showDashboardToast('Unable to copy meeting link.', 'error');
    }
  };

  const handleCancelSelectedMeeting = async (meeting: MeetingRecord) => {
    const confirmed = await showDashboardConfirmation({
      title: 'Cancel this meeting?',
      message: `"${meeting.title}" will be removed from the project schedule.`,
      confirmLabel: 'Cancel meeting',
      modalClassName: 'meeting-cancel-confirmation',
      hideCancel: true,
      hideHeaderIcon: true,
      destructive: true
    });
    if (!confirmed) return;

    setCancellingEventId(`meeting-${meeting.id}`);
    try {
      await deleteProjectMeeting(meeting);
      addAuditLog('Project meeting canceled', `Meeting "${meeting.title}" canceled.`, 'trash');
      showDashboardToast('Meeting cancelled.', 'info');
      setSelectedEventId(null);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unable to cancel this meeting.';
      showDashboardToast(message, 'error');
    } finally {
      setCancellingEventId(null);
    }
  };

  const selectedDateEventCount = timelineEvents.filter(
    (event) => event.dateKey === selectedCalDate
  ).length;
  const selectedDateLabel = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  }).format(parseLocalDate(selectedCalDate));

  const filterLabel =
    calFilter === 'meetings'
      ? 'Meetings'
      : calFilter === 'pinned'
        ? 'Pinned'
        : calFilter === 'reminders'
          ? 'Reminders'
          : 'Filter';

  const currentMinutesNow = nowTick.getHours() * 60 + nowTick.getMinutes();
  const currentTimeTopPx = ((currentMinutesNow - startHour * 60) / 60) * HOUR_ROW_HEIGHT;
  const showCurrentTimeLine =
    calViewMode === 'week' &&
    weekDateKeys.has(todayStr) &&
    currentMinutesNow >= startHour * 60 &&
    currentMinutesNow <= (endHour + 1) * 60;
  const todayColIndex = weekDays.findIndex((d) => d.dateKey === todayStr);

  const visibleHeaderMembers = accessibleMembers.slice(0, 3);
  const extraHeaderMembers = Math.max(0, accessibleMembers.length - visibleHeaderMembers.length);

  return (
    <section
      ref={cardRef}
      className={cx('actual-calendar-card', 'cal-modern-card')}
      aria-label="Schedule calendar"
    >
      {/* Top Page Header matching Reference Picture */}
      <div className={cx('cal-modern-page-head')}>
        <div className={cx('cal-modern-page-title-block')}>
          <h2 className={cx('cal-modern-page-title')}>Calendar</h2>
          <p className={cx('cal-modern-page-subtitle')}>
            Your Personalized Calendar: The Smart Way to Stay on Top of Things
          </p>
        </div>

        <div className={cx('cal-modern-page-right')}>
          <div className={cx('cal-modern-calendar-actions')}>
          <button
            type="button"
            className={cx('cal-modern-sync-btn')}
            onClick={handleAddToAppleCalendar}
          >
            <CalendarIcon size={18} aria-hidden="true" />
            <span>Add to Apple Calendar</span>
          </button>
          <div className={cx('cal-google-calendar-control')}>
            <button
              type="button"
              className={cx('cal-modern-sync-btn')}
              onClick={handleSyncGoogleCalendar}
              disabled={googleCalendarBusy || googleCalendarConnected === null}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
                className={cx('cal-gcal-svg')}
              >
                <rect x="3" y="3" width="18" height="18" rx="3" fill="#FFFFFF" stroke="#E2E8F0" />
                <path d="M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v2H3V6Z" fill="#4285F4" />
                <path d="M18 3a3 3 0 0 1 3 3v2h-3V3Z" fill="#1967D2" />
                <path d="M16 18h5v-2.5L16 21v-3Z" fill="#EA4335" />
                <path d="M18 8h3v8h-3V8Z" fill="#FBBC04" />
                <path d="M6 18h10v3H6a3 3 0 0 1-3-3h3Z" fill="#34A853" />
                <text
                  x="12"
                  y="15.8"
                  textAnchor="middle"
                  fontSize="8.5"
                  fontWeight="700"
                  fill="#1E293B"
                  fontFamily="DM Sans, sans-serif"
                >
                  31
                </text>
              </svg>
              <span>
                {googleCalendarBusy
                  ? googleCalendarBusyAction === 'connect' ? 'Connecting…' : 'Syncing…'
                  : googleCalendarConnected ? 'Sync Google Calendar' : 'Connect Google Calendar'}
              </span>
            </button>
            <div className={cx('cal-google-connection-state', { 'is-disconnected': googleCalendarConnected === false })}>
              <span title={googleCalendarEmail || undefined}>
                {googleCalendarConnected
                  ? `Connected${googleCalendarEmail ? ` · ${googleCalendarEmail}` : ''}`
                  : googleCalendarConnected === null ? 'Checking Google status…' : 'Google not connected'}
              </span>
              {googleCalendarConnected && (
                <>
                  <span className={cx('cal-google-connection-divider')} aria-hidden="true" />
                  <button
                    type="button"
                    className={cx('cal-google-disconnect-btn')}
                    onClick={handleDisconnectGoogleCalendar}
                    disabled={googleCalendarBusy}
                  >
                    Disconnect
                  </button>
                </>
              )}
            </div>
          </div>
          </div>
        </div>
      </div>

      {/* Row 2 Toolbar matching Reference Picture */}
      <div className={cx('cal-modern-toolbar')}>
        <div className={cx('cal-modern-left')}>
          <div className={cx('cal-modern-dropdown-wrap')} data-cal-menu="true">
            <button
              type="button"
              id="cal-month-year-label"
              className={cx('cal-modern-month-trigger')}
              aria-expanded={monthPickerOpen}
              onClick={() => {
                setMonthPickerOpen((prev) => !prev);
                setFilterDropdownOpen(false);
                setViewDropdownOpen(false);
                setNewEventMenuOpen(false);
              }}
            >
              <span>{selectedDateLabel}</span>
              <ChevronDown size={16} />
            </button>

            {monthPickerOpen && (
              <div className={cx('cal-month-picker-popover')} role="dialog" aria-label="Choose date">
                <div className={cx('cal-mp-year-row')}>
                  <button
                    type="button"
                    className={cx('cal-modern-icon-btn')}
                    aria-label="Previous year"
                    onClick={() => handleShiftYear(-1)}
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <span className={cx('cal-mp-year-label')}>{calYear}</span>
                  <button
                    type="button"
                    className={cx('cal-modern-icon-btn')}
                    aria-label="Next year"
                    onClick={() => handleShiftYear(1)}
                  >
                    <ChevronRight size={15} />
                  </button>
                </div>

                <div className={cx('cal-mp-months-grid')}>
                  {SHORT_MONTH_NAMES.map((label, idx) => (
                    <button
                      key={label}
                      type="button"
                      className={cx('cal-mp-month-btn', { active: idx === calMonth })}
                      onClick={() => handleSelectMonth(idx)}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className={cx('cal-mp-week-actions')}>
                  <button
                    type="button"
                    id="cal-prev-month"
                    className={cx('cal-modern-today-btn')}
                    onClick={() => handleNavigate(-1)}
                  >
                    Prev {calViewMode === 'week' ? 'week' : 'month'}
                  </button>
                  <button
                    type="button"
                    id="cal-today-btn"
                    className={cx('cal-modern-today-btn', 'is-primary')}
                    onClick={handleGoToday}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    id="cal-next-month"
                    className={cx('cal-modern-today-btn')}
                    onClick={() => handleNavigate(1)}
                  >
                    Next {calViewMode === 'week' ? 'week' : 'month'}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className={cx('cal-modern-summary-row')}>
            {accessibleMembers.length > 0 && (
              <div className={cx('cal-modern-avatar-stack')} aria-hidden="true">
                {visibleHeaderMembers.map((member, idx) => {
                  const src = getAvatarSource(member);
                  const initials = member.initials || getUserInitials(member.name || member.email);
                  return src ? (
                    <img
                      key={member.email || member.firebaseUid || idx}
                      src={src}
                      alt=""
                      className={cx('cal-modern-avatar-img')}
                    />
                  ) : (
                    <span
                      key={member.email || member.firebaseUid || idx}
                      className={cx('cal-modern-avatar-fallback')}
                    >
                      {initials}
                    </span>
                  );
                })}
                {extraHeaderMembers > 0 && (
                  <span className={cx('cal-modern-avatar-more')}>+{extraHeaderMembers}</span>
                )}
              </div>
            )}
            <span className={cx('cal-modern-summary-text')}>
              <span>
                {accessibleMembers.length} {accessibleMembers.length === 1 ? 'Member' : 'Members'}
              </span>
              <span aria-hidden="true">•</span>
              <span>
                <CalendarIcon size={13} className={cx('cal-inline-icon')} /> {selectedDateEventCount}{' '}
                {selectedDateEventCount === 1 ? 'Event' : 'Events'}
              </span>
            </span>
          </div>
        </div>

        <div className={cx('cal-modern-actions')}>
          <div className={cx('cal-modern-dropdown-wrap')} data-cal-menu="true">
            <button
              type="button"
              className={cx('cal-modern-outline-btn', { 'is-active': calFilter !== 'all' })}
              aria-expanded={filterDropdownOpen}
              onClick={() => {
                setFilterDropdownOpen((prev) => !prev);
                setViewDropdownOpen(false);
                setMonthPickerOpen(false);
                setNewEventMenuOpen(false);
              }}
            >
              <span>{filterLabel}</span>
              <Filter size={14} />
            </button>

            {filterDropdownOpen && (
              <div className={cx('cal-modern-dropdown-menu')} role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className={cx('cal-modern-dropdown-item', { active: calFilter === 'all' })}
                  onClick={() => {
                    setCalFilter('all');
                    setFilterDropdownOpen(false);
                  }}
                >
                  All Events
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={cx('cal-modern-dropdown-item', { active: calFilter === 'meetings' })}
                  onClick={() => {
                    setCalFilter('meetings');
                    setFilterDropdownOpen(false);
                  }}
                >
                  All Meetings
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={cx('cal-modern-dropdown-item', { active: calFilter === 'pinned' })}
                  onClick={() => {
                    setCalFilter('pinned');
                    setFilterDropdownOpen(false);
                  }}
                >
                  Pinned Meetings
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={cx('cal-modern-dropdown-item', { active: calFilter === 'reminders' })}
                  onClick={() => {
                    setCalFilter('reminders');
                    setFilterDropdownOpen(false);
                  }}
                >
                  Reminders
                </button>
              </div>
            )}
          </div>

          <div className={cx('cal-modern-dropdown-wrap')} data-cal-menu="true">
            <button
              type="button"
              className={cx('cal-modern-outline-btn')}
              aria-expanded={viewDropdownOpen}
              onClick={() => {
                setViewDropdownOpen((prev) => !prev);
                setFilterDropdownOpen(false);
                setMonthPickerOpen(false);
                setNewEventMenuOpen(false);
              }}
            >
              <span>{calViewMode === 'week' ? 'Week' : 'Month'}</span>
              <ChevronDown size={14} />
            </button>

            {viewDropdownOpen && (
              <div className={cx('cal-modern-dropdown-menu')} role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className={cx('cal-modern-dropdown-item', { active: calViewMode === 'week' })}
                  onClick={() => {
                    setCalViewMode('week');
                    setViewDropdownOpen(false);
                  }}
                >
                  Week View
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={cx('cal-modern-dropdown-item', { active: calViewMode === 'month' })}
                  onClick={() => {
                    setCalViewMode('month');
                    setViewDropdownOpen(false);
                  }}
                >
                  Month View
                </button>
              </div>
            )}
          </div>

          <div className={cx('cal-modern-dropdown-wrap')} data-cal-menu="true">
            <button
              type="button"
              className={cx('cal-modern-primary-btn')}
              aria-expanded={newEventMenuOpen}
              onClick={() => {
                setNewEventMenuOpen((prev) => !prev);
                setFilterDropdownOpen(false);
                setViewDropdownOpen(false);
                setMonthPickerOpen(false);
              }}
            >
              <span>New Event</span>
              <Plus size={15} />
            </button>

            {newEventMenuOpen && (
              <div className={cx('cal-modern-dropdown-menu')} role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className={cx('cal-modern-dropdown-item')}
                  onClick={() => handleOpenCreateModal('schedule')}
                >
                  Schedule meeting
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={cx('cal-modern-dropdown-item')}
                  onClick={() => handleOpenCreateModal('instant')}
                >
                  Start instant meeting
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={cx('cal-modern-dropdown-item')}
                  onClick={() => handleOpenCreateModal('reminder')}
                >
                  Add reminder
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Main Calendar Canvas */}
      {calViewMode === 'week' ? (
        <div className={cx('cal-timeline-wrap')}>
          <div className={cx('cal-timeline-scroll')} ref={timelineScrollRef}>
            <div className={cx('cal-timeline-shell')}>
              {/* Sticky Day Header Row */}
              <div className={cx('cal-timeline-header')}>
                <div className={cx('cal-time-gutter-head')} />
                {weekDays.map((day) => {
                  const isToday = day.dateKey === todayStr;
                  return (
                    <button
                      key={day.dateKey}
                      type="button"
                      className={cx('cal-timeline-day-head', {
                        'is-today': isToday
                      })}
                      onClick={() => {
                        setSelectedCalDate(day.dateKey);
                        setActiveModal({ type: 'daySchedule', dateKey: day.dateKey });
                      }}
                    >
                      <span>
                        {day.weekdayShort}, {String(day.dayNum).padStart(2, '0')}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Body Grid */}
              <div
                className={cx('cal-timeline-body')}
                style={{ height: `${hoursList.length * HOUR_ROW_HEIGHT}px` }}
              >
                {/* Left Hour Axis */}
                <div className={cx('cal-time-gutter')}>
                  {hoursList.map((hour) => (
                    <div
                      key={hour}
                      className={cx('cal-time-label')}
                      style={{ height: `${HOUR_ROW_HEIGHT}px` }}
                    >
                      <span>{formatHourAxisLabel(hour)}</span>
                    </div>
                  ))}
                </div>

                {/* 7 Day Columns */}
                <div className={cx('cal-timeline-columns')}>
                  <div className={cx('cal-hour-gridlines')} aria-hidden="true">
                    {hoursList.map((hour) => (
                      <div
                        key={hour}
                        className={cx('cal-hour-gridline')}
                        style={{ height: `${HOUR_ROW_HEIGHT}px` }}
                      />
                    ))}
                  </div>

                  {/* Current time red indicator line */}
                  {showCurrentTimeLine && (
                    <div
                      className={cx('cal-current-time-line')}
                      style={{ top: `${currentTimeTopPx}px` }}
                      aria-hidden="true"
                    >
                      <div
                        className={cx('cal-current-time-solid')}
                        style={{
                          left: `${Math.max(0, todayColIndex) * (100 / 7)}%`,
                          width: `${100 / 7}%`
                        }}
                      >
                        <span className={cx('cal-current-time-dot')} />
                      </div>
                    </div>
                  )}

                  {weekDays.map((day, dayIndex) => {
                    const isToday = day.dateKey === todayStr;
                    const dayEvents = weekEvents
                      .filter((ev) => ev.dateKey === day.dateKey)
                      .sort((a, b) => a.startMinutes - b.startMinutes);

                    return (
                      <div
                        key={day.dateKey}
                        className={cx('cal-timeline-col', {
                          'has-hatched': isToday,
                          'is-shaded': !isToday && day.isWeekend && dayEvents.length === 0
                        })}
                        onClick={() => {
                          setSelectedEventId(null);
                          setSelectedCalDate(day.dateKey);
                        }}
                      >
                        {dayEvents.map((ev, evIdx) => {
                          const topPx = Math.max(
                            4,
                            ((ev.startMinutes - startHour * 60) / 60) * HOUR_ROW_HEIGHT
                          );
                          const durationMins = Math.max(50, ev.endMinutes - ev.startMinutes);
                          const heightPx = Math.max(
                            72,
                            (durationMins / 60) * HOUR_ROW_HEIGHT - 8
                          );
                          const isSelectedCard = selectedEventId === ev.id || ev.isLive;

                          const prevEv = evIdx > 0 ? dayEvents[evIdx - 1] : null;
                          const overlapsPrev =
                            prevEv && ev.startMinutes < prevEv.endMinutes && evIdx % 2 === 1;

                          return (
                            <button
                              key={ev.id}
                              type="button"
                              className={cx('cal-timeline-event', `tone-${ev.tone}`, {
                                'is-highlighted': isSelectedCard,
                                'is-shifted': Boolean(overlapsPrev)
                              })}
                              style={{
                                top: `${topPx}px`,
                                height: `${heightPx}px`
                              }}
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedCalDate(day.dateKey);
                                setPopoverDayIndex(dayIndex);
                                setSelectedEventId((prev) => (prev === ev.id ? null : ev.id));
                              }}
                            >
                              {isSelectedCard && (
                                <svg
                                  width="16"
                                  height="16"
                                  viewBox="0 0 24 24"
                                  fill="currentColor"
                                  aria-hidden="true"
                                  className={cx('cal-event-sparkle')}
                                >
                                  <path d="M12 2l1.6 5.4L19 9l-5.4 1.6L12 16l-1.6-5.4L5 9l5.4-1.6L12 2zm7 12l.8 2.2L22 17l-2.2.8L19 20l-.8-2.2L16 17l2.2-.8L19 14z" />
                                </svg>
                              )}

                              <span className={cx('cal-event-icon-badge')} aria-hidden="true">
                                {ev.kind === 'meeting' ? (
                                  ev.pinned ? (
                                    <Pin size={14} />
                                  ) : (
                                    <Video size={14} />
                                  )
                                ) : ev.kind === 'reminder' ? (
                                  <Bell size={14} />
                                ) : (
                                  <CheckSquare size={14} />
                                )}
                              </span>

                              <div className={cx('cal-event-card-footer')}>
                                <span className={cx('cal-event-card-title')}>{ev.title}</span>
                                <span className={cx('cal-event-card-time')}>
                                  {ev.startLabel} - {ev.endLabel}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Floating Event Detail Popover anchored in visible viewport */}
          {selectedEvent && (
            <aside
              className={cx('cal-event-popover', {
                'align-left': popoverDayIndex >= 4
              })}
              role="dialog"
              aria-label={selectedEvent.title}
            >
              <div className={cx('cal-popover-top')}>
                <div className={cx('cal-popover-title-chip')}>
                  <span className={cx('cal-popover-monogram')}>
                    {selectedEvent.title.trim().charAt(0).toUpperCase() || 'E'}
                  </span>
                  <span className={cx('cal-popover-chip-text')}>{selectedEvent.title}</span>
                </div>

                <div className={cx('cal-popover-top-actions')}>
                  <button
                    type="button"
                    className={cx('cal-popover-icon-btn')}
                    title="Edit or open day schedule"
                    aria-label="Open day schedule"
                    onClick={() =>
                      setActiveModal({ type: 'daySchedule', dateKey: selectedEvent.dateKey })
                    }
                  >
                    <Pencil size={14} />
                  </button>
                  {selectedEvent.meeting?.canCancel && (
                    <button
                      type="button"
                      className={cx('cal-popover-icon-btn', 'is-danger')}
                      title="Cancel meeting"
                      aria-label="Cancel meeting"
                      disabled={cancellingEventId === selectedEvent.id}
                      onClick={() => {
                        if (selectedEvent.meeting) {
                          void handleCancelSelectedMeeting(selectedEvent.meeting);
                        }
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    className={cx('cal-popover-icon-btn')}
                    aria-label="Close event details"
                    onClick={() => setSelectedEventId(null)}
                  >
                    <X size={15} />
                  </button>
                </div>
              </div>

              <div className={cx('cal-popover-body')}>
                <p className={cx('cal-popover-kicker')}>
                  {selectedEvent.kind === 'meeting'
                    ? 'Event'
                    : selectedEvent.kind === 'reminder'
                      ? 'Reminder'
                      : 'Task'}{' '}
                  on{' '}
                  {new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(
                    parseLocalDate(selectedEvent.dateKey)
                  )}
                </p>
                <h4 className={cx('cal-popover-heading')}>{selectedEvent.title}</h4>
                <p className={cx('cal-popover-subtitle')}>{selectedEvent.subtitle}</p>

                <div className={cx('cal-popover-time-chips')}>
                  <span className={cx('cal-popover-meta-box')}>
                    <Clock size={13} />
                    <span>
                      {formatTime24Short(selectedEvent.startMinutes)} -{' '}
                      {formatTime24Short(selectedEvent.endMinutes)}
                    </span>
                  </span>
                  <span className={cx('cal-popover-meta-box')}>
                    {new Intl.DateTimeFormat(undefined, {
                      day: '2-digit',
                      month: 'long'
                    }).format(parseLocalDate(selectedEvent.dateKey))}
                  </span>
                </div>

                {selectedEvent.kind === 'meeting' && (
                  <div className={cx('cal-popover-section')}>
                    <span className={cx('cal-popover-section-label')}>Attendees:</span>
                    <div className={cx('cal-popover-attendees-row')}>
                      <div className={cx('cal-modern-avatar-stack')}>
                        {selectedEvent.attendees.slice(0, 4).map((person, idx) => {
                          const src = getAvatarSource(person);
                          const initials =
                            person.initials || getUserInitials(person.name || person.email);
                          return src ? (
                            <img
                              key={person.firebaseUid || person.email || idx}
                              src={src}
                              alt={person.name || 'Attendee'}
                              className={cx('cal-modern-avatar-img')}
                            />
                          ) : (
                            <span
                              key={person.firebaseUid || person.email || idx}
                              className={cx('cal-modern-avatar-fallback')}
                            >
                              {initials}
                            </span>
                          );
                        })}
                        {selectedEvent.attendees.length > 4 && (
                          <span className={cx('cal-modern-avatar-more')}>
                            +{selectedEvent.attendees.length - 4}
                          </span>
                        )}
                        {selectedEvent.attendees.length === 0 && (
                          <span className={cx('cal-popover-empty-attendees')}>
                            <Users size={13} /> Team invitees
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        className={cx('cal-popover-share-btn')}
                        onClick={() => void handleShareMeetingLink(selectedEvent)}
                      >
                        <Link2 size={13} />
                        <span>Share link</span>
                      </button>
                    </div>
                  </div>
                )}

                {selectedEvent.hostName && (
                  <p className={cx('cal-popover-host-line')}>
                    Hosted by <strong>{selectedEvent.hostName}</strong>
                  </p>
                )}
              </div>

              <button
                type="button"
                className={cx('cal-popover-cta')}
                onClick={() => {
                  if (selectedEvent.meeting && !selectedEvent.isEnded) {
                    openMeteredMeetingModal(selectedEvent.meeting);
                    setSelectedEventId(null);
                  } else if (selectedEvent.task) {
                    openTaskDetails(selectedEvent.task.id);
                    setSelectedEventId(null);
                  } else {
                    setActiveModal({ type: 'daySchedule', dateKey: selectedEvent.dateKey });
                    setSelectedEventId(null);
                  }
                }}
              >
                {selectedEvent.meeting && !selectedEvent.isEnded
                  ? 'Join to Meeting'
                  : selectedEvent.task
                    ? 'Open Task Details'
                    : 'View Day Schedule'}
              </button>
            </aside>
          )}
        </div>
      ) : (
        /* Month View accessible via Week/Month dropdown */
        <div className={cx('cal-month-table-wrap')}>
          <div className={cx('cal-weekdays-row')}>
            {WEEKDAY_NAMES.map((day) => (
              <div key={day}>{day}</div>
            ))}
          </div>

          <div className={cx('cal-days-month-grid')} id="cal-days-month-grid">
            {monthCells.map((cell) => {
              const isToday = cell.dateKey === todayStr;
              const isSelected = cell.dateKey === selectedCalDate;

              const dayMeetings =
                calFilter === 'all' || calFilter === 'meetings' || calFilter === 'pinned'
                  ? meetings.filter(
                      (m) => m.date === cell.dateKey && (calFilter !== 'pinned' || m.pinned)
                    )
                  : [];
              const dayReminders =
                calFilter === 'all' || calFilter === 'reminders'
                  ? reminders.filter((r) => r.date === cell.dateKey)
                  : [];
              const dayTasks =
                calFilter === 'all'
                  ? accessibleTasks.filter((t) => {
                      const dueKey = t.date || t.due_date;
                      const startKey = t.startDate || t.start_date;
                      if (!dueKey) return false;
                      if (dueKey === cell.dateKey) return true;
                      if (startKey && cell.dateKey >= startKey && cell.dateKey <= dueKey)
                        return true;
                      return false;
                    })
                  : [];

              return (
                <div
                  key={cell.dateKey}
                  className={cx('cal-month-day-cell', {
                    'other-month': cell.otherMonth,
                    'is-today': isToday
                  })}
                  data-date={cell.dateKey}
                  style={
                    isSelected
                      ? {
                          borderColor: '#FF5722',
                          borderWidth: '1.5px',
                          boxShadow: 'inset 0 0 0 1px #FF5722'
                        }
                      : undefined
                  }
                  onClick={() => {
                    setSelectedCalDate(cell.dateKey);
                    setActiveModal({ type: 'daySchedule', dateKey: cell.dateKey });
                  }}
                >
                  <div className={cx('cal-day-num')}>
                    <span>{cell.dayNum}</span>
                    {isToday && <span className={cx('cal-today-pill')}>TODAY</span>}
                  </div>

                  {dayMeetings.map((m) => (
                    <div
                      key={m.id}
                      className={cx('cal-event-pin', 'meeting')}
                      title={`${m.time || ''} — ${m.title} (${m.projectName || ''})`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedCalDate(cell.dateKey);
                        setActiveModal({ type: 'daySchedule', dateKey: cell.dateKey });
                      }}
                    >
                      {(m.startTime || m.time || '').slice(0, 5)} {m.title}
                    </div>
                  ))}

                  {dayReminders.map((r) => (
                    <div key={r.id} className={cx('cal-event-pin', 'reminder')} title={r.title}>
                      {(r.time || '').slice(0, 5)} {r.title}
                    </div>
                  ))}

                  {dayTasks.map((t) => {
                    const isEnd = (t.date || t.due_date) === cell.dateKey;
                    const isStart = (t.startDate || t.start_date) === cell.dateKey;
                    const spanLabel =
                      isStart && !isEnd ? 'Start: ' : !isStart && !isEnd ? '↳ ' : '';
                    return (
                      <div
                        key={t.id}
                        className={cx('cal-event-pin', 'work')}
                        title={`${t.project}: ${t.title}`}
                      >
                        <span>
                          {spanLabel}
                          {t.title}
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};

export const CalendarDaysGrid: React.FC = () => {
  const { accessibleTasks, projects, openTaskDetails } = useDashboard();
  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.projectId, p.name])),
    [projects]
  );

  const columns = useMemo(() => {
    const groups: Array<{
      title: string;
      urgency: string;
      tasks: TaskItem[];
    }> = [
      { title: 'Today', urgency: 'today', tasks: [] },
      { title: 'Tomorrow', urgency: 'tomorrow', tasks: [] },
      { title: 'This Week', urgency: 'this-week', tasks: [] },
      { title: 'Next Week', urgency: 'next-week', tasks: [] },
      { title: 'Completed', urgency: 'completed', tasks: [] }
    ];

    accessibleTasks.forEach((task) => {
      if (task.status === 'Done') {
        groups[4].tasks.push(task);
        return;
      }
      const dueDateKey = task.date || task.due_date;
      if (isValidDateKey(dueDateKey)) {
        const diff = getDateDayOffset(dueDateKey);
        if (diff <= 0) groups[0].tasks.push(task);
        else if (diff === 1) groups[1].tasks.push(task);
        else if (diff <= 7) groups[2].tasks.push(task);
        else groups[3].tasks.push(task);
        return;
      }
      const dueText = String(task.due || '').toLowerCase();
      if (dueText.includes('today')) groups[0].tasks.push(task);
      else if (dueText.includes('tomorrow')) groups[1].tasks.push(task);
      else groups[2].tasks.push(task);
    });

    groups.forEach((col, index) => {
      if (index === 4) {
        col.tasks.sort((a, b) =>
          String(b.updatedAt || b.createdAt || b.date || '').localeCompare(
            String(a.updatedAt || a.createdAt || a.date || '')
          )
        );
      } else {
        col.tasks.sort((a, b) =>
          String(a.date || '9999-12-31').localeCompare(String(b.date || '9999-12-31'))
        );
      }
    });

    return groups;
  }, [accessibleTasks]);

  return (
    <div className={cx('calendar-days-grid')} id="calendar-days-grid">
      {columns.map((col) => (
        <div key={col.title} className={cx('calendar-day-col')} data-urgency={col.urgency}>
          <div className={cx('calendar-day-title')}>
            <span className={cx('calendar-day-title-label')}>
              <span className={cx('calendar-day-status-dot')} aria-hidden="true" />
              <span>{col.title}</span>
            </span>
            <span className={cx('calendar-day-count')}>{col.tasks.length}</span>
          </div>

          {col.tasks.length === 0 ? (
            <div className={cx('calendar-day-empty')}>No tasks scheduled</div>
          ) : (
            col.tasks.map((t) => {
              const projName =
                t.project || (t.projectId ? projectNameById.get(t.projectId) : '') || 'Workspace';
              const tagLabel = t.tag || t.category || 'Task';
              const dueLabel =
                t.status === 'Done'
                  ? STATUS_BADGE[t.status]
                  : formatHumanDateLabel(t.date || t.due_date) !== 'Not selected'
                    ? formatHumanDateLabel(t.date || t.due_date)
                    : t.due || STATUS_BADGE[t.status] || 'Scheduled';

              return (
                <button
                  key={t.id}
                  type="button"
                  className={cx('calendar-task-chip')}
                  onClick={() => openTaskDetails(t.id)}
                >
                  <div className={cx('calendar-task-top')}>
                    <span className={cx('calendar-task-project')}>{projName}</span>
                    <span className={cx('calendar-task-due')}>{dueLabel}</span>
                  </div>
                  <strong>{t.title}</strong>
                  <div className={cx('calendar-chip-meta')}>
                    <span className={cx('calendar-task-category')}>{tagLabel}</span>
                    <span className={cx('calendar-task-due')}>
                      {STATUS_BADGE[t.status] || t.status}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      ))}
    </div>
  );
};

interface SingleMiniCalendarProps {
  title: string;
  selectedDate: string;
  otherDate: string;
  role: 'start' | 'end';
  minDate?: string | null;
  maxDate?: string | null;
  onSelectDate: (dateKey: string) => void;
}

const SingleMiniCalendar: React.FC<SingleMiniCalendarProps> = ({
  title,
  selectedDate,
  otherDate,
  role,
  minDate,
  maxDate,
  onSelectDate
}) => {
  const initialDate = isValidDateKey(selectedDate)
    ? parseLocalDate(selectedDate)
    : isValidDateKey(minDate)
      ? parseLocalDate(minDate!)
      : new Date();
  const [viewMonth, setViewMonth] = useState(
    () => new Date(initialDate.getFullYear(), initialDate.getMonth(), 1)
  );

  useEffect(() => {
    if (isValidDateKey(selectedDate)) {
      const parsed = parseLocalDate(selectedDate);
      setViewMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1));
    }
  }, [selectedDate]);

  const year = viewMonth.getFullYear();
  const month = viewMonth.getMonth();
  const todayKey = toLocalDateKey();
  const cells = useMemo(() => getMonthGridDays(year, month), [year, month]);

  const canGoPrev = useMemo(() => {
    if (!isValidDateKey(minDate)) return true;
    const m = parseLocalDate(minDate!);
    const minMonth = new Date(m.getFullYear(), m.getMonth(), 1);
    return new Date(year, month - 1, 1) >= minMonth;
  }, [minDate, year, month]);

  const canGoNext = useMemo(() => {
    if (!isValidDateKey(maxDate)) return true;
    const m = parseLocalDate(maxDate!);
    const maxMonth = new Date(m.getFullYear(), m.getMonth(), 1);
    return new Date(year, month + 1, 1) <= maxMonth;
  }, [maxDate, year, month]);

  const rangeStart = role === 'start' ? selectedDate : otherDate;
  const rangeEnd = role === 'start' ? otherDate : selectedDate;

  return (
    <div className="project-time-span-calendar">
      <div className="project-time-span-calendar-label">{title}</div>
      <div className="project-time-span-calendar-navigation">
        <button
          type="button"
          className="project-time-span-calendar-nav"
          aria-label={`Previous month for ${title}`}
          disabled={!canGoPrev}
          onClick={() => setViewMonth(new Date(year, month - 1, 1))}
        >
          &lsaquo;
        </button>
        <div className="project-time-span-calendar-heading">
          {MONTH_NAMES[month]} {year}
        </div>
        <button
          type="button"
          className="project-time-span-calendar-nav"
          aria-label={`Next month for ${title}`}
          disabled={!canGoNext}
          onClick={() => setViewMonth(new Date(year, month + 1, 1))}
        >
          &rsaquo;
        </button>
      </div>
      <div className="project-time-span-calendar-weekdays">
        {COMPACT_WEEKDAYS.map((w, idx) => (
          <span key={idx}>{w}</span>
        ))}
      </div>
      <div className="project-time-span-calendar-days">
        {cells.map((cell) => {
          const isBeforeMin = Boolean(minDate && cell.dateKey < minDate);
          const isAfterMax = Boolean(maxDate && cell.dateKey > maxDate);
          const disabled = isBeforeMin || isAfterMax;
          const isToday = cell.dateKey === todayKey;
          const isSelected = cell.dateKey === selectedDate;
          const isOther = cell.dateKey === otherDate;
          const isInRange =
            isValidDateKey(rangeStart) &&
            isValidDateKey(rangeEnd) &&
            cell.dateKey > rangeStart &&
            cell.dateKey < rangeEnd;

          const dayClasses = [
            'project-time-span-calendar-day',
            cell.otherMonth ? 'is-outside-month' : '',
            isToday ? 'is-today' : '',
            isSelected || (role === 'start' && isSelected) || (role === 'end' && isOther)
              ? role === 'start' && isSelected
                ? 'is-start-date'
                : ''
              : '',
            role === 'end' && isSelected ? 'is-end-date' : '',
            role === 'start' && isOther ? 'is-end-date' : '',
            role === 'end' && isOther ? 'is-start-date' : '',
            isInRange ? 'is-in-range' : ''
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <button
              key={cell.dateKey}
              type="button"
              className={dayClasses}
              disabled={disabled}
              onClick={() => onSelectDate(cell.dateKey)}
            >
              {cell.dayNum}
            </button>
          );
        })}
      </div>
      <div className="project-time-span-selected-date">
        {formatHumanDateLabel(selectedDate)}
      </div>
    </div>
  );
};

export interface ScheduleCalendarPickerProps {
  startDate: string;
  dueDate: string;
  minDate?: string | null;
  maxDate?: string | null;
  onChange: (range: { startDate: string; dueDate: string }) => void;
}

export const ScheduleCalendarPicker: React.FC<ScheduleCalendarPickerProps> = ({
  startDate,
  dueDate,
  minDate,
  maxDate,
  onChange
}) => {
  const todayKey = toLocalDateKey();
  const effectiveMin = normalizeDateKey(minDate) || todayKey;
  const effectiveMax = normalizeDateKey(maxDate);

  const clamp = (value: string) => {
    let next = isValidDateKey(value) ? value : effectiveMin;
    if (effectiveMin && next < effectiveMin) next = effectiveMin;
    if (effectiveMax && next > effectiveMax) next = effectiveMax;
    return next;
  };

  return (
    <div className={cx('cal-schedule-picker-card')}>
      <div className={cx('cal-schedule-header')}>
        <div className={cx('cal-schedule-title')}>Task Timeline</div>
      </div>

      <div
        className={`project-time-span-calendars ${cx('cal-schedule-calendar-grid')}`}
      >
        <SingleMiniCalendar
          title="Start Date"
          role="start"
          selectedDate={startDate}
          otherDate={dueDate}
          minDate={effectiveMin}
          maxDate={effectiveMax}
          onSelectDate={(nextStart) => {
            const clampedStart = clamp(nextStart);
            const nextDue = !dueDate || dueDate < clampedStart ? clampedStart : dueDate;
            onChange({ startDate: clampedStart, dueDate: nextDue });
          }}
        />
        <SingleMiniCalendar
          title="Due Date"
          role="end"
          selectedDate={dueDate}
          otherDate={startDate}
          minDate={effectiveMin}
          maxDate={effectiveMax}
          onSelectDate={(nextDue) => {
            const clampedDue = clamp(nextDue);
            const nextStart = !startDate || startDate > clampedDue ? clampedDue : startDate;
            onChange({ startDate: nextStart, dueDate: clampedDue });
          }}
        />
      </div>
    </div>
  );
};

export interface DropdownDatePickerProps {
  label: string;
  value: string;
  minDate?: string | null;
  maxDate?: string | null;
  onChange: (dateKey: string) => void;
}

export const DropdownDatePicker: React.FC<DropdownDatePickerProps> = ({
  label,
  value,
  minDate,
  maxDate,
  onChange
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('click', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  return (
    <div
      ref={rootRef}
      className={cx('cal-sprint-date-picker', { 'is-open': isOpen })}
    >
      <button
        type="button"
        className={cx('cal-sprint-date-trigger')}
        aria-expanded={isOpen}
        onClick={(e) => {
          e.stopPropagation();
          setIsOpen((prev) => !prev);
        }}
      >
        <span className={cx('cal-sprint-date-trigger-label')}>{label}</span>
        <span className={cx('cal-sprint-date-trigger-date')}>
          {formatHumanDateLabel(value)}
        </span>
      </button>

      <div className={cx('cal-sprint-date-popover')} hidden={!isOpen}>
        {isOpen && (
          <div className="project-time-span-calendars" style={{ gridTemplateColumns: '1fr' }}>
            <SingleMiniCalendar
              title={label}
              role="start"
              selectedDate={value}
              otherDate={value}
              minDate={minDate}
              maxDate={maxDate}
              onSelectDate={(next) => {
                onChange(next);
                setIsOpen(false);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
};

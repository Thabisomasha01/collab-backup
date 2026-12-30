import { createContext, useContext } from 'react';
import type { ChatAttachment, ChatMessage, ChatParticipant, Conversation } from '../types/dashboard';
import { getUserInitials } from './DashboardContext';

export interface TeammateRecord {
  firebaseUid: string;
  name: string;
  email: string;
  role: string;
  profileImage?: string;
  initials: string;
  tone?: string;
  isOnline: boolean;
  lastSeenAt?: string | null;
}

export interface NormalizedCallParticipant {
  firebaseUid: string;
  name: string;
  status?: string;
  email?: string;
  initials: string;
  profileImage?: string;
  role?: string;
  isMuted?: boolean;
  isCameraOff?: boolean;
  invitedAt?: string;
  joinedAt?: string;
}

export interface NormalizedCallRecord {
  callId: string;
  conversationId: string;
  projectId?: string | null;
  callType: 'audio' | 'video';
  status: 'ringing' | 'active' | 'accepted' | 'ended' | 'missed' | 'declined' | string;
  stateVersion?: number;
  initiatorUid: string;
  initiatorName: string;
  initiatorAvatar?: string;
  calleeUid?: string;
  calleeName?: string;
  calleeAvatar?: string;
  conversationName?: string;
  conversationType?: string;
  ringExpiresAt?: string | null;
  participantInvitedAt?: string | null;
  participantStatus?: string | null;
  participants: NormalizedCallParticipant[];
  startedAt?: string | null;
  answeredAt?: string | null;
  endedAt?: string | null;
  durationSeconds?: number;
  isMissed?: boolean;
  missedReason?: string;
  endReason?: string;
}

export interface ActiveCallSession {
  call: NormalizedCallRecord;
  isOutgoing: boolean;
  startedAtMs: number | null;
  elapsedSeconds: number;
  statusText: string;
  canInvite: boolean;
}

export interface MessagesCallContextValue {
  conversations: Conversation[];
  teammates: TeammateRecord[];
  activeConversationId: string | null;
  activeConversation: Conversation | null;
  messages: ChatMessage[];
  callHistory: NormalizedCallRecord[];
  hasOlderMessages: boolean;
  loadingConversations: boolean;
  loadingMessages: boolean;
  loadingOlderMessages: boolean;
  messagesError: string;
  presenceMap: Record<string, { isOnline: boolean; lastSeenAt?: string | null }>;
  selectConversation: (conversationId: string | null) => void;
  refreshConversations: (options?: { selectLatest?: boolean }) => Promise<Conversation[]>;
  loadOlderMessages: () => Promise<void>;
  sendMessage: (payload: {
    body: string;
    attachments?: ChatAttachment[];
    replyToId?: string | null;
    forwardedFrom?: { senderName?: string; conversationName?: string } | null;
  }) => Promise<ChatMessage | null>;
  editMessage: (messageId: string, body: string) => Promise<void>;
  toggleReaction: (messageId: string, emoji: string) => Promise<void>;
  togglePinMessage: (messageId: string, pinned: boolean) => Promise<void>;
  toggleDecisionMessage: (messageId: string, isDecision: boolean) => Promise<void>;
  deleteMessage: (messageId: string, scope: 'me' | 'everyone') => Promise<void>;
  forwardMessage: (message: ChatMessage, targetConversationId: string) => Promise<void>;
  createConversation: (payload: {
    projectId?: string | null;
    type: 'channel' | 'group' | 'direct' | 'dm';
    name?: string;
    linkedTaskId?: string | null;
    memberFirebaseUids: string[];
  }) => Promise<Conversation | null>;
  clearConversation: (conversationId: string) => Promise<void>;
  deleteConversation: (conversationId: string) => Promise<void>;
  deleteChannel: (conversationId: string) => Promise<void>;
  addConversationMembers: (conversationId: string, memberFirebaseUids: string[]) => Promise<boolean>;
  joinConversation: (conversationId: string) => Promise<boolean>;
  catchUpConversation: (conversationId: string) => Promise<{ summaryId: string; summary: string } | null>;
  restorePendingCatchUpSummary: (conversationId: string) => Promise<{ summaryId: string; summary: string } | null>;
  shareCatchUpSummary: (conversationId: string, summaryId: string) => Promise<boolean>;
  linkTaskToMessage: (messageId: string, taskId: string, taskTitle?: string) => void;
  activeCall: ActiveCallSession | null;
  incomingCall: NormalizedCallRecord | null;
  startingCall: {
    callType: 'audio' | 'video';
    conversationName: string;
    profileImage?: string;
    initials?: string;
    isGroup?: boolean;
    participants?: Array<{
      firebaseUid: string;
      name: string;
      initials: string;
      profileImage?: string;
    }>;
  } | null;
  callError: string;
  dismissCallError: () => void;
  startCall: (callType: 'audio' | 'video', targetConversation?: Conversation | null) => Promise<void>;
  acceptIncomingCall: () => Promise<void>;
  declineIncomingCall: () => Promise<void>;
  hangUpCall: () => Promise<void>;
  inviteToCall: (participantUids: string[], projectId?: string | null) => Promise<void>;
  joinOngoingCall: (call: NormalizedCallRecord) => Promise<void>;
}

export const MessagesCallContext = createContext<MessagesCallContextValue | null>(null);

export function useMessagesCall(): MessagesCallContextValue {
  const ctx = useContext(MessagesCallContext);
  if (!ctx) {
    throw new Error('useMessagesCall must be used within MessagesCallProvider');
  }
  return ctx;
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === 'object' ? (value as UnknownRecord) : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string'
    ? value
    : typeof value === 'number'
      ? String(value)
      : fallback;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function normalizeCallStatus(value: unknown, fallback = ''): string {
  return asString(value).trim().toLowerCase() || fallback;
}

function normalizeAttachments(raw: unknown): ChatAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is UnknownRecord => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      ...item,
      id: typeof item.id === 'string' ? item.id : undefined,
      name: String(item.name || item.fileName || 'Attachment'),
      fileName: String(item.fileName || item.name || 'Attachment'),
      mimeType: String(
        item.mimeType || item.mime_type || item.type || 'application/octet-stream'
      ),
      size: Number(item.size || 0),
      url: typeof item.url === 'string' ? item.url : undefined,
      dataUrl:
        typeof item.dataUrl === 'string'
          ? item.dataUrl
          : typeof item.data_url === 'string'
            ? item.data_url
            : typeof item.data === 'string'
              ? item.data
              : undefined,
      isVoiceNote: Boolean(item.isVoiceNote || item.is_voice_note),
      durationSeconds: Number(item.durationSeconds ?? item.duration_seconds ?? 0),
      waveformPeaks: Array.isArray(item.waveformPeaks || item.waveform_peaks)
        ? ((item.waveformPeaks || item.waveform_peaks) as number[])
        : undefined
    }));
}

function normalizeReactions(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object') return {};
  const result: Record<string, string[]> = {};
  if (Array.isArray(raw)) {
    raw.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      const reaction = entry as { emoji?: unknown; users?: unknown };
      const emoji = String(reaction.emoji || '');
      if (!emoji || !Array.isArray(reaction.users)) return;
      const users = reaction.users.map((user) => String(user)).filter(Boolean);
      if (users.length) result[emoji] = users;
    });
    return result;
  }
  Object.entries(raw as UnknownRecord).forEach(([emoji, val]) => {
    if (Array.isArray(val)) {
      const uids = val.map((x) => String(x)).filter(Boolean);
      if (uids.length) result[emoji] = uids;
    } else if (typeof val === 'number' && val > 0) {
      result[emoji] = Array.from({ length: val }, (_, idx) => `u_${idx}`);
    }
  });
  return result;
}

export function normalizeChatMessage(rawInput: unknown): ChatMessage {
  const raw = asRecord(rawInput);
  const id = String(raw.message_id || raw.messageId || raw.id || '');
  const convId = String(raw.conversation_id || raw.conversationId || '');
  const senderUid = String(
    raw.sender_firebase_uid || raw.senderFirebaseUid || raw.senderId || ''
  );
  const replyRaw =
    raw.reply_to && typeof raw.reply_to === 'object'
      ? asRecord(raw.reply_to)
      : raw.replyTo && typeof raw.replyTo === 'object'
        ? asRecord(raw.replyTo)
        : null;
  const replyToId =
    raw.reply_to_message_id || raw.replyToMessageId || replyRaw?.id || null;
  const forwardedRaw =
    raw.forwarded_from && typeof raw.forwarded_from === 'object'
      ? asRecord(raw.forwarded_from)
      : raw.forwardedFrom && typeof raw.forwardedFrom === 'object'
        ? asRecord(raw.forwardedFrom)
        : null;
  const senderType = asString(raw.sender_type ?? raw.senderType, 'user');
  const avatarFallback = senderType === 'bot' ? '/images/favicon.png' : '';
  const senderAvatar = asString(
    raw.sender_profile_image ?? raw.senderProfileImage ?? raw.senderAvatar,
    avatarFallback
  );
  const readByRaw = raw.read_by ?? raw.readBy;

  return {
    ...raw,
    id,
    messageId: id,
    conversationId: convId,
    clientMessageId: asOptionalString(raw.client_message_id ?? raw.clientMessageId),
    senderId: senderUid,
    senderFirebaseUid: senderUid,
    senderType,
    senderName: asString(
      raw.sender_name ?? raw.senderName ?? raw.senderEmail,
      'Teammate'
    ),
    senderEmail: asString(raw.sender_email ?? raw.senderEmail, ''),
    senderAvatar,
    senderProfileImage: senderAvatar,
    body: String(raw.body ?? raw.text ?? ''),
    attachments: normalizeAttachments(raw.attachments),
    replyToMessageId: replyToId ? String(replyToId) : null,
    replyTo: replyRaw
      ? {
          id: String(replyRaw.message_id || replyRaw.id || replyToId || ''),
          senderName: asString(replyRaw.sender_name ?? replyRaw.senderName, 'Teammate'),
          body: String(replyRaw.body || '')
        }
      : null,
    forwardedFrom: forwardedRaw
      ? {
          senderName: asString(forwardedRaw.sender_name ?? forwardedRaw.senderName, ''),
          conversationName: asString(
            forwardedRaw.conversation_name ?? forwardedRaw.conversationName,
            ''
          )
        }
      : null,
    reactions: normalizeReactions(raw.reactions),
    isPinned: Boolean(raw.is_pinned ?? raw.isPinned),
    isDecision: Boolean(raw.is_decision ?? raw.isDecision),
    linkedTaskId: asNullableString(raw.linked_task_id ?? raw.linkedTaskId),
    linkedProjectId: asNullableString(raw.linked_project_id ?? raw.linkedProjectId),
    linkedTaskTitle: asNullableString(raw.linked_task_title ?? raw.linkedTaskTitle),
    readBy: Array.isArray(readByRaw) ? readByRaw.map((uid) => String(uid)) : [],
    readAt: asNullableString(raw.read_at ?? raw.readAt),
    editedAt: asNullableString(raw.edited_at ?? raw.editedAt),
    deletedForEveryone: Boolean(
      raw.is_deleted || raw.deleted_for_everyone || raw.deletedForEveryone
    ),
    createdAt: String(raw.created_at || raw.createdAt || new Date().toISOString())
  };
}

export function normalizeConversation(rawInput: unknown): Conversation {
  const raw = asRecord(rawInput);
  const id = String(raw.conversation_id || raw.conversationId || raw.id || '');
  const type = String(raw.conversation_type || raw.type || 'channel').toLowerCase();
  const membersRaw = Array.isArray(raw.members)
    ? raw.members
    : Array.isArray(raw.participants)
      ? raw.participants
      : [];
  const participants: ChatParticipant[] = membersRaw.map((memberRaw) => {
    const m = asRecord(memberRaw);
    const uid = String(m.firebase_uid || m.firebaseUid || m.uid || m.id || '');
    const name = String(m.name || m.displayName || m.email || 'Teammate');
    const avatar = asString(
      m.profile_image ?? m.profileImage ?? m.photoURL ?? m.avatar,
      ''
    );
    return {
      ...m,
      id: uid,
      uid,
      firebaseUid: uid,
      name,
      email: String(m.email || ''),
      avatar,
      profileImage: avatar,
      initials: asString(m.initials, getUserInitials(name)),
      tone: asString(m.tone, 'teal'),
      role: String(m.role || m.profession || m.industry || '').trim(),
      industry: String(m.industry || '').trim(),
      isOnline: Boolean(m.is_online ?? m.isOnline),
      lastSeenAt: asNullableString(m.last_seen_at ?? m.lastSeenAt)
    };
  });
  const memberUidsRaw = raw.member_uids ?? raw.memberUids;

  return {
    ...raw,
    id,
    conversationId: id,
    type,
    createdByFirebaseUid: String(
      raw.created_by_firebase_uid || raw.createdByFirebaseUid || ''
    ),
    name: String(raw.name || raw.title || 'Conversation'),
    title: String(raw.title || raw.name || 'Conversation'),
    projectName: String(raw.project_name || raw.projectName || ''),
    memberCount: Number(raw.member_count ?? raw.memberCount ?? 0),
    projectId: asNullableString(raw.project_id ?? raw.projectId),
    linkedTaskId: asNullableString(raw.linked_task_id ?? raw.linkedTaskId),
    participants,
    memberUids: Array.isArray(memberUidsRaw)
      ? memberUidsRaw.map((uid) => String(uid)).filter(Boolean)
      : participants.map((p) => p.firebaseUid).filter((uid): uid is string => Boolean(uid)),
    unreadCount: Number(raw.unread_count ?? raw.unreadCount ?? 0),
    unreadCallCount: Number(raw.unread_call_count ?? raw.unreadCallCount ?? 0),
    unreadCallType: String(
      raw.unread_call_type ?? raw.unreadCallType ?? 'audio'
    ).toLowerCase(),
    lastMessageText: String(
      raw.latest_message_body ?? raw.last_message_text ?? raw.lastMessageText ?? ''
    ),
    lastMessageAt: String(
      raw.latest_message_created_at ||
        raw.last_message_at ||
        raw.lastMessageAt ||
        raw.updated_at ||
        ''
    )
  };
}

export function normalizeCallRecord(rawInput: unknown): NormalizedCallRecord {
  const raw = asRecord(rawInput);
  const callId = String(raw.call_id || raw.callId || raw.id || '');
  const rawType = String(raw.call_type || raw.callType || 'audio').toLowerCase();
  const callType: 'audio' | 'video' = rawType === 'video' ? 'video' : 'audio';
  const participantsRaw = Array.isArray(raw.participants) ? raw.participants : [];
  const participants: NormalizedCallParticipant[] = participantsRaw.map((partRaw) => {
    const p = asRecord(partRaw);
    const uid = asString(p.firebase_uid || p.firebaseUid || p.userId || p.uid);
    const name = String(p.name || p.display_name || p.displayName || p.email || 'Teammate');
    return {
      firebaseUid: uid,
      name,
      status: normalizeCallStatus(p.status || p.participant_status),
      email: asString(p.email, ''),
      initials: asString(p.initials, getUserInitials(name)),
      profileImage: asString(p.profile_image ?? p.profileImage ?? p.photoURL ?? p.avatar, ''),
      role: asString(p.role, ''),
      isMuted: Boolean(p.is_muted ?? p.muted),
      isCameraOff: Boolean(p.is_camera_off ?? p.cameraOff),
      invitedAt: asOptionalString(p.invited_at ?? p.invitedAt),
      joinedAt: asOptionalString(p.joined_at ?? p.joinedAt)
    };
  });

  const startedAt = asNullableString(raw.started_at ?? raw.startedAt ?? raw.created_at);
  const endedAt = asNullableString(raw.ended_at ?? raw.endedAt);
  const status = normalizeCallStatus(raw.status || raw.call_status, 'ringing');
  const rawStateVersion = raw.state_version ?? raw.stateVersion;
  const stateVersion = Number(rawStateVersion);
  let durationSeconds = ['ringing', 'missed', 'declined'].includes(status)
    ? 0
    : Number(raw.duration_seconds ?? raw.durationSeconds ?? 0);
  if (!durationSeconds && startedAt && endedAt && ['active', 'ended'].includes(status)) {
    const startMs = new Date(startedAt).getTime();
    const endMs = new Date(endedAt).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      durationSeconds = Math.round((endMs - startMs) / 1000);
    }
  }
  return {
    callId,
    conversationId: String(raw.conversation_id || raw.conversationId || ''),
    projectId: asNullableString(raw.project_id ?? raw.projectId),
    callType,
    status,
    stateVersion: rawStateVersion === null || rawStateVersion === undefined || !Number.isFinite(stateVersion)
      ? undefined
      : stateVersion,
    initiatorUid: String(
      raw.initiator_uid ||
        raw.initiatorUid ||
        raw.initiator_firebase_uid ||
        raw.initiatorFirebaseUid ||
        raw.caller_uid ||
        raw.callerUid ||
        raw.callerId ||
        raw.initiatorId ||
        ''
    ),
    initiatorName: String(
      raw.initiator_name ||
        raw.initiatorName ||
        raw.caller_name ||
        raw.callerName ||
        'Teammate'
    ),
    initiatorAvatar: asString(
      raw.initiator_profile_image ??
        raw.initiatorAvatar ??
        raw.caller_profile_image ??
        raw.callerAvatar,
      ''
    ),
    calleeUid: asString(
      raw.callee_uid || raw.calleeUid || raw.callee_firebase_uid || raw.calleeFirebaseUid,
      ''
    ),
    calleeName: asString(raw.callee_name ?? raw.calleeName, ''),
    calleeAvatar: asString(raw.callee_profile_image ?? raw.calleeAvatar, ''),
    conversationName: asString(raw.conversation_name ?? raw.conversationName, ''),
    conversationType: asString(raw.conversation_type ?? raw.conversationType, ''),
    ringExpiresAt: asNullableString(raw.ring_expires_at ?? raw.ringExpiresAt),
    participantInvitedAt: asNullableString(
      raw.participant_invited_at ?? raw.participantInvitedAt
    ),
    participantStatus: normalizeCallStatus(
      raw.participant_status || raw.participantStatus
    ) || null,
    participants,
    startedAt,
    answeredAt: asNullableString(raw.answered_at ?? raw.answeredAt),
    endedAt,
    durationSeconds,
    isMissed: status === 'missed' || status === 'declined',
    missedReason: asString(raw.missed_reason ?? raw.missedReason, ''),
    endReason: asString(raw.end_reason ?? raw.endReason, '')
  };
}

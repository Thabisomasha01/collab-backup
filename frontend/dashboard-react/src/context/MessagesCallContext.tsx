import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { ApiError, api, apiBaseUrl } from '../services/api';
import type { ChatAttachment, ChatMessage, Conversation } from '../types/dashboard';
import { getAvatarSource, getUserInitials, useDashboard } from './DashboardContext';

const CALL_RINGTONE_URL = new URL('../../../images/microsoft_ringtone.mp3', import.meta.url).href;
const CALL_RINGBACK_INTERVAL_MS = 6000;
const CALL_RINGBACK_COUNT = 5;
const CALL_RING_DURATION_MS = CALL_RINGBACK_INTERVAL_MS * CALL_RINGBACK_COUNT;

function isInactiveCallError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'CALL_NOT_ACTIVE';
}

function isMissingCallParticipantError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'CALL_PARTICIPANT_NOT_FOUND';
}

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
  status: 'ringing' | 'active' | 'ended' | 'missed' | 'declined' | string;
  initiatorUid: string;
  initiatorName: string;
  initiatorAvatar?: string;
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
  iceServers?: RTCIceServer[];
}

export interface RemotePeerMedia {
  firebaseUid: string;
  name: string;
  initials: string;
  profileImage?: string;
  stream: MediaStream | null;
  isMuted?: boolean;
  isCameraOff?: boolean;
  connectionState?: string;
}

export interface ActiveCallSession {
  call: NormalizedCallRecord;
  isOutgoing: boolean;
  startedAtMs: number | null;
  elapsedSeconds: number;
  isMuted: boolean;
  isCameraOff: boolean;
  statusText: string;
  canInvite: boolean;
}

interface MessagesCallContextValue {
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
  // Calls
  activeCall: ActiveCallSession | null;
  incomingCall: NormalizedCallRecord | null;
  startingCall: { callType: 'audio' | 'video'; conversationName: string } | null;
  callError: string;
  dismissCallError: () => void;
  localStream: MediaStream | null;
  remotePeers: RemotePeerMedia[];
  startCall: (callType: 'audio' | 'video', targetConversation?: Conversation | null) => Promise<void>;
  acceptIncomingCall: () => Promise<void>;
  declineIncomingCall: () => Promise<void>;
  hangUpCall: () => Promise<void>;
  toggleMute: () => void;
  toggleCamera: () => Promise<void>;
  inviteToCall: (participantUids: string[]) => Promise<void>;
  joinOngoingCall: (call: NormalizedCallRecord) => Promise<void>;
}

const MessagesCallContext = createContext<MessagesCallContextValue | null>(null);

declare global {
  interface Window {
    io?: (
      uri: string,
      opts?: Record<string, unknown>
    ) => {
      connected: boolean;
      auth: Record<string, unknown>;
      connect: () => void;
      disconnect: () => void;
      emit: (event: string, ...args: any[]) => void;
      on: (event: string, fn: (...args: any[]) => void) => void;
      off: (event: string, fn?: (...args: any[]) => void) => void;
    };
  }
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
];

let socketScriptPromise: Promise<void> | null = null;

function loadSocketIoClient(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.io) return Promise.resolve();
  if (socketScriptPromise) return socketScriptPromise;

  socketScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `${apiBaseUrl}/socket.io/socket.io.js`;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      socketScriptPromise = null;
      reject(new Error('Unable to load Socket.IO client'));
    };
    document.head.appendChild(script);
  });
  return socketScriptPromise;
}

function normalizeAttachments(raw: unknown): ChatAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      ...item,
      id: typeof item.id === 'string' ? item.id : undefined,
      name: String(item.name || item.fileName || 'Attachment'),
      fileName: String(item.fileName || item.name || 'Attachment'),
      mimeType: String(item.mimeType || item.mime_type || item.type || 'application/octet-stream'),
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
  Object.entries(raw as Record<string, unknown>).forEach(([emoji, val]) => {
    if (Array.isArray(val)) {
      const uids = val.map((x) => String(x)).filter(Boolean);
      if (uids.length) result[emoji] = uids;
    } else if (typeof val === 'number' && val > 0) {
      result[emoji] = Array.from({ length: val }, (_, idx) => `u_${idx}`);
    }
  });
  return result;
}

export function normalizeChatMessage(raw: any): ChatMessage {
  const id = String(raw?.message_id || raw?.messageId || raw?.id || '');
  const convId = String(raw?.conversation_id || raw?.conversationId || '');
  const senderUid = String(
    raw?.sender_firebase_uid || raw?.senderFirebaseUid || raw?.senderId || ''
  );
  const replyRaw = raw?.reply_to || raw?.replyTo || null;
  const replyToId = raw?.reply_to_message_id || raw?.replyToMessageId || replyRaw?.id || null;
  const forwardedRaw = raw?.forwarded_from || raw?.forwardedFrom || null;

  return {
    ...raw,
    id,
    messageId: id,
    conversationId: convId,
    clientMessageId: raw?.client_message_id || raw?.clientMessageId,
    senderId: senderUid,
    senderFirebaseUid: senderUid,
    senderType: raw?.sender_type || raw?.senderType || 'user',
    senderName: raw?.sender_name || raw?.senderName || raw?.senderEmail || 'Teammate',
    senderEmail: raw?.sender_email || raw?.senderEmail || '',
    senderAvatar:
      raw?.sender_profile_image || raw?.senderProfileImage || raw?.senderAvatar ||
      ((raw?.sender_type || raw?.senderType) === 'bot' ? '/images/favicon.png' : ''),
    senderProfileImage:
      raw?.sender_profile_image || raw?.senderProfileImage || raw?.senderAvatar ||
      ((raw?.sender_type || raw?.senderType) === 'bot' ? '/images/favicon.png' : ''),
    body: String(raw?.body ?? raw?.text ?? ''),
    attachments: normalizeAttachments(raw?.attachments),
    replyToMessageId: replyToId ? String(replyToId) : null,
    replyTo: replyRaw
      ? {
          id: String(replyRaw.message_id || replyRaw.id || replyToId || ''),
          senderName: replyRaw.sender_name || replyRaw.senderName || 'Teammate',
          body: String(replyRaw.body || '')
        }
      : null,
    forwardedFrom: forwardedRaw
      ? {
          senderName: forwardedRaw.sender_name || forwardedRaw.senderName || '',
          conversationName: forwardedRaw.conversation_name || forwardedRaw.conversationName || ''
        }
      : null,
    reactions: normalizeReactions(raw?.reactions),
    isPinned: Boolean(raw?.is_pinned ?? raw?.isPinned),
    isDecision: Boolean(raw?.is_decision ?? raw?.isDecision),
    linkedTaskId: raw?.linked_task_id || raw?.linkedTaskId || null,
    linkedProjectId: raw?.linked_project_id || raw?.linkedProjectId || null,
    linkedTaskTitle: raw?.linked_task_title || raw?.linkedTaskTitle || null,
    readBy: Array.isArray(raw?.read_by || raw?.readBy) ? raw.read_by || raw.readBy : [],
    readAt: raw?.read_at || raw?.readAt || null,
    editedAt: raw?.edited_at || raw?.editedAt || null,
    deletedForEveryone: Boolean(raw?.is_deleted || raw?.deleted_for_everyone || raw?.deletedForEveryone),
    createdAt: String(raw?.created_at || raw?.createdAt || new Date().toISOString())
  };
}

export function normalizeConversation(raw: any): Conversation {
  const id = String(raw?.conversation_id || raw?.conversationId || raw?.id || '');
  const type = String(raw?.conversation_type || raw?.type || 'channel').toLowerCase();
  const membersRaw = Array.isArray(raw?.members)
    ? raw.members
    : Array.isArray(raw?.participants)
      ? raw.participants
      : [];
  const participants = membersRaw.map((m: any) => {
    const uid = String(m?.firebase_uid || m?.firebaseUid || m?.uid || m?.id || '');
    const name = String(m?.name || m?.displayName || m?.email || 'Teammate');
    return {
      ...m,
      id: uid,
      uid,
      firebaseUid: uid,
      name,
      email: String(m?.email || ''),
      avatar: m?.profile_image || m?.profileImage || m?.photoURL || m?.avatar || '',
      profileImage: m?.profile_image || m?.profileImage || m?.photoURL || m?.avatar || '',
      initials: m?.initials || getUserInitials(name),
      tone: m?.tone || 'teal',
      role: String(m?.role || m?.profession || m?.industry || '').trim(),
      industry: String(m?.industry || '').trim(),
      isOnline: Boolean(m?.is_online ?? m?.isOnline),
      lastSeenAt: m?.last_seen_at || m?.lastSeenAt || null
    };
  });

  return {
    ...raw,
    id,
    conversationId: id,
    type,
    createdByFirebaseUid: String(raw?.created_by_firebase_uid || raw?.createdByFirebaseUid || ''),
    name: String(raw?.name || raw?.title || 'Conversation'),
    title: String(raw?.title || raw?.name || 'Conversation'),
    projectName: String(raw?.project_name || raw?.projectName || ''),
    memberCount: Number(raw?.member_count ?? raw?.memberCount ?? 0),
    projectId: raw?.project_id || raw?.projectId || null,
    linkedTaskId: raw?.linked_task_id || raw?.linkedTaskId || null,
    participants,
    memberUids: Array.isArray(raw?.member_uids || raw?.memberUids)
      ? raw.member_uids || raw.memberUids
      : participants.map((p: any) => p.firebaseUid).filter(Boolean),
    unreadCount: Number(raw?.unread_count ?? raw?.unreadCount ?? 0),
    unreadCallCount: Number(raw?.unread_call_count ?? raw?.unreadCallCount ?? 0),
    unreadCallType: String(raw?.unread_call_type ?? raw?.unreadCallType ?? 'audio').toLowerCase(),
    lastMessageText: String(raw?.latest_message_body ?? raw?.last_message_text ?? raw?.lastMessageText ?? ''),
    lastMessageAt: String(
      raw?.latest_message_created_at || raw?.last_message_at || raw?.lastMessageAt || raw?.updated_at || ''
    )
  };
}

export function normalizeCallRecord(raw: any): NormalizedCallRecord {
  const callId = String(raw?.call_id || raw?.callId || raw?.id || '');
  const rawType = String(raw?.call_type || raw?.callType || 'audio').toLowerCase();
  const callType: 'audio' | 'video' = rawType === 'video' ? 'video' : 'audio';
  const participantsRaw = Array.isArray(raw?.participants) ? raw.participants : [];
  const participants: NormalizedCallParticipant[] = participantsRaw.map((p: any) => {
    const uid = String(p?.firebase_uid || p?.firebaseUid || p?.userId || p?.uid || '');
    const name = String(p?.name || p?.display_name || p?.displayName || p?.email || 'Teammate');
    return {
      firebaseUid: uid,
      name,
      status: String(p?.status || 'ringing').toLowerCase(),
      email: p?.email || '',
      initials: p?.initials || getUserInitials(name),
      profileImage: p?.profile_image || p?.profileImage || p?.avatar || '',
      role: p?.role || '',
      isMuted: Boolean(p?.is_muted ?? p?.muted),
      isCameraOff: Boolean(p?.is_camera_off ?? p?.cameraOff),
      invitedAt: p?.invited_at || p?.invitedAt,
      joinedAt: p?.joined_at || p?.joinedAt
    };
  });

  const startedAt = raw?.started_at || raw?.startedAt || raw?.created_at || null;
  const endedAt = raw?.ended_at || raw?.endedAt || null;
  const status = String(raw?.status || 'ringing').toLowerCase();
  let durationSeconds = ['ringing', 'missed', 'declined'].includes(status)
    ? 0
    : Number(raw?.duration_seconds ?? raw?.durationSeconds ?? 0);
  if (!durationSeconds && startedAt && endedAt && ['active', 'ended'].includes(status)) {
    const startMs = new Date(startedAt).getTime();
    const endMs = new Date(endedAt).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      durationSeconds = Math.round((endMs - startMs) / 1000);
    }
  }
  return {
    callId,
    conversationId: String(raw?.conversation_id || raw?.conversationId || ''),
    projectId: raw?.project_id || raw?.projectId || null,
    callType,
    status,
    initiatorUid: String(
      raw?.initiator_uid ||
      raw?.initiatorUid ||
      raw?.initiator_firebase_uid ||
      raw?.caller_uid ||
      raw?.callerUid ||
      raw?.initiatorId ||
      ''
    ),
    initiatorName: String(
      raw?.initiator_name ||
      raw?.initiatorName ||
      raw?.caller_name ||
      raw?.callerName ||
      raw?.initiatorName ||
      'Teammate'
    ),
    initiatorAvatar: raw?.initiator_profile_image || raw?.initiatorAvatar || '',
    calleeName: raw?.callee_name || raw?.calleeName || '',
    calleeAvatar: raw?.callee_profile_image || raw?.calleeAvatar || '',
    conversationName: raw?.conversation_name || raw?.conversationName || '',
    conversationType: raw?.conversation_type || raw?.conversationType || '',
    ringExpiresAt: raw?.ring_expires_at || raw?.ringExpiresAt || null,
    participantInvitedAt: raw?.participant_invited_at || raw?.participantInvitedAt || null,
    participantStatus: String(raw?.participant_status || raw?.participantStatus || '').toLowerCase() || null,
    participants,
    startedAt,
    answeredAt: raw?.answered_at || raw?.answeredAt || null,
    endedAt,
    durationSeconds,
    isMissed: status === 'missed' || status === 'declined',
    missedReason: raw?.missed_reason || raw?.missedReason || '',
    endReason: raw?.end_reason || raw?.endReason || '',
    iceServers: Array.isArray(raw?.ice_servers || raw?.iceServers)
      ? raw.ice_servers || raw.iceServers
      : undefined
  };
}

export const MessagesCallProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    firebaseUser,
    authReady,
    currentUser,
    activeView,
    projects,
    accessibleMembers,
    pendingMessageContext,
    clearPendingMessageContext,
    setMessagesUnreadCount,
    showDashboardToast,
    collabSettings
  } = useDashboard();

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [callHistory, setCallHistory] = useState<NormalizedCallRecord[]>([]);
  const [hasOlderMessages, setHasOlderMessages] = useState(false);
  const [olderMessagesCursor, setOlderMessagesCursor] = useState<string | null>(null);
  const [loadingConversations, setLoadingConversations] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [messagesError, setMessagesError] = useState('');
  const [presenceMap, setPresenceMap] = useState<
    Record<string, { isOnline: boolean; lastSeenAt?: string | null }>
  >({});

  // Call state
  const [activeCall, setActiveCall] = useState<ActiveCallSession | null>(null);
  const [incomingCall, setIncomingCall] = useState<NormalizedCallRecord | null>(null);
  const [startingCall, setStartingCall] = useState<{
    callType: 'audio' | 'video';
    conversationName: string;
  } | null>(null);
  const [callError, setCallError] = useState('');
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remotePeers, setRemotePeers] = useState<RemotePeerMedia[]>([]);

  const socketRef = useRef<ReturnType<NonNullable<typeof window.io>> | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  activeConversationIdRef.current = activeConversationId;
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  const conversationsRef = useRef<Conversation[]>([]);
  conversationsRef.current = conversations;
  const teammatesRef = useRef<TeammateRecord[]>([]);
  const activeCallRef = useRef<ActiveCallSession | null>(null);
  activeCallRef.current = activeCall;
  const incomingCallRef = useRef<NormalizedCallRecord | null>(null);
  incomingCallRef.current = incomingCall;
  const localStreamRef = useRef<MediaStream | null>(null);
  localStreamRef.current = localStream;
  const reactionVersionRef = useRef(new Map<string, number>());

  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const iceRestartingRef = useRef<Set<string>>(new Set());
  const pendingIceCandidatesRef = useRef<Map<string, RTCIceCandidateInit[]>>(new Map());
  const remoteStreamsRef = useRef<Map<string, MediaStream>>(new Map());
  const ringAudioRef = useRef<HTMLAudioElement | null>(null);
  const ringAudioBlockedRef = useRef(false);
  const ringAudioTimerRef = useRef<number | null>(null);
  const ringAudioCountRef = useRef(0);
  const ringSynthStopRef = useRef<(() => void) | null>(null);
  const seenUnreadMessageIdsRef = useRef<Set<string>>(new Set());

  const currentUid = firebaseUser?.uid || currentUser?.uid || '';

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) || null,
    [conversations, activeConversationId]
  );

  // Compute teammates merging project members, accessibleMembers, and conversation participants + live presence
  const teammates = useMemo<TeammateRecord[]>(() => {
    const map = new Map<string, TeammateRecord>();
    const addPerson = (raw: any) => {
      const uid = String(raw?.firebaseUid || raw?.firebase_uid || raw?.uid || '').trim();
      if (!uid || uid === currentUid) return;
      const existing = map.get(uid);
      const presence = presenceMap[uid];
      const name = String(raw?.name || raw?.displayName || existing?.name || raw?.email || 'Teammate');
      const isOnline =
        presence !== undefined
          ? presence.isOnline
          : Boolean(raw?.isOnline ?? raw?.is_online ?? existing?.isOnline);
      const lastSeenAt =
        presence?.lastSeenAt ?? raw?.lastSeenAt ?? raw?.last_seen_at ?? existing?.lastSeenAt ?? null;
      map.set(uid, {
        firebaseUid: uid,
        name,
        email: String(raw?.email || existing?.email || ''),
        role: String(raw?.role || existing?.role || 'Member'),
        profileImage: getAvatarSource(raw) || existing?.profileImage || '',
        initials: raw?.initials || existing?.initials || getUserInitials(name),
        tone: raw?.tone || existing?.tone || 'teal',
        isOnline,
        lastSeenAt
      });
    };

    projects.forEach((p) => {
      if (p.creatorFirebaseUid) {
        addPerson({
          firebaseUid: p.creatorFirebaseUid,
          name: p.creatorName,
          email: p.creatorEmail,
          initials: p.creatorInitials,
          profileImage: p.creatorProfileImage,
          tone: p.creatorTone,
          role: 'Project Owner'
        });
      }
      (p.acceptedMembers || []).forEach(addPerson);
    });
    accessibleMembers.forEach(addPerson);
    conversations.forEach((conv) => {
      (conv.participants || []).forEach(addPerson);
    });

    return [...map.values()].sort((a, b) => {
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }, [projects, accessibleMembers, conversations, currentUid, presenceMap]);
  teammatesRef.current = teammates;

  // Update total unread count badge in DashboardContext whenever conversations change
  useEffect(() => {
    const total = conversations.reduce(
      (sum, conversation) =>
        sum +
        (Number(conversation.unreadCount) || 0) +
        (Number(conversation.unreadCallCount) || 0),
      0
    );
    setMessagesUnreadCount(total);
  }, [conversations, setMessagesUnreadCount]);

  // Ringtone helpers
  const stopRingtone = useCallback(() => {
    ringAudioBlockedRef.current = false;
    ringAudioCountRef.current = 0;
    if (ringAudioTimerRef.current !== null) {
      window.clearTimeout(ringAudioTimerRef.current);
      ringAudioTimerRef.current = null;
    }
    if (ringAudioRef.current) {
      try {
        ringAudioRef.current.pause();
        ringAudioRef.current.currentTime = 0;
      } catch {
        // ignore
      }
      ringAudioRef.current = null;
    }
    if (ringSynthStopRef.current) {
      ringSynthStopRef.current();
      ringSynthStopRef.current = null;
    }
  }, []);

  const startRingtone = useCallback(() => {
    stopRingtone();
    if (!collabSettings.soundNotifs) return;
    try {
      const audio = new Audio(CALL_RINGTONE_URL);
      audio.loop = false;
      audio.volume = 0.72;
      audio.preload = 'auto';
      ringAudioRef.current = audio;
      const playNextRing = () => {
        if (ringAudioRef.current !== audio || ringAudioCountRef.current >= CALL_RINGBACK_COUNT) return;
        ringAudioCountRef.current += 1;
        audio.currentTime = 0;
        void audio.play().then(
          () => {
            ringAudioBlockedRef.current = false;
          },
          () => {
            ringAudioBlockedRef.current = true;
          }
        );
        if (ringAudioCountRef.current < CALL_RINGBACK_COUNT) {
          ringAudioTimerRef.current = window.setTimeout(playNextRing, CALL_RINGBACK_INTERVAL_MS);
        }
      };
      playNextRing();
    } catch {
      // ignore
    }
  }, [collabSettings.soundNotifs, stopRingtone]);

  useEffect(() => {
    if (!incomingCall || !collabSettings.soundNotifs) return;
    const retryBlockedRingtone = () => {
      const audio = ringAudioRef.current;
      if (!audio || !ringAudioBlockedRef.current) return;
      void audio.play().then(
        () => {
          ringAudioBlockedRef.current = false;
        },
        () => {}
      );
    };
    document.addEventListener('pointerdown', retryBlockedRingtone);
    document.addEventListener('keydown', retryBlockedRingtone);
    return () => {
      document.removeEventListener('pointerdown', retryBlockedRingtone);
      document.removeEventListener('keydown', retryBlockedRingtone);
    };
  }, [incomingCall?.callId, collabSettings.soundNotifs]);

  const startRingback = useCallback(() => {
    stopRingtone();
    if (!collabSettings.soundNotifs) return;
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const context = new AudioCtx();
      const gain = context.createGain();
      const lowTone = context.createOscillator();
      const highTone = context.createOscillator();
      let stopped = false;
      let ringCount = 0;
      let timer: number | null = null;
      const isContextRunning = () => context.state === 'running';

      gain.gain.value = 0.0001;
      lowTone.type = 'sine';
      lowTone.frequency.value = 440;
      highTone.type = 'sine';
      highTone.frequency.value = 480;
      lowTone.connect(gain);
      highTone.connect(gain);
      gain.connect(context.destination);
      lowTone.start();
      highTone.start();

      const scheduleRing = async () => {
        if (stopped || ringCount >= CALL_RINGBACK_COUNT) return;
        if (!isContextRunning()) {
          try {
            await context.resume();
          } catch (error) {
            console.error('Unable to resume the outgoing call ringback:', error);
          }
          if (stopped) return;
          if (!isContextRunning()) {
            timer = window.setTimeout(() => { void scheduleRing(); }, CALL_RINGBACK_INTERVAL_MS);
            return;
          }
        }

        const now = context.currentTime;
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.055, now + 0.1);
        gain.gain.setValueAtTime(0.055, now + 1.8);
        gain.gain.linearRampToValueAtTime(0.0001, now + 1.9);
        ringCount += 1;
        if (ringCount < CALL_RINGBACK_COUNT) {
          timer = window.setTimeout(() => { void scheduleRing(); }, CALL_RINGBACK_INTERVAL_MS);
        }
      };
      ringSynthStopRef.current = () => {
        stopped = true;
        if (timer !== null) window.clearTimeout(timer);
        try {
          lowTone.stop();
          highTone.stop();
        } catch {
          // ignore
        }
        void context.close().catch((error) => {
          console.error('Unable to close outgoing call ringback audio:', error);
        });
      };
      void scheduleRing();
    } catch {
      console.error('Unable to initialize outgoing call ringback audio.');
    }
  }, [collabSettings.soundNotifs, stopRingtone]);

  // WebRTC cleanup helper
  const cleanupWebRtc = useCallback(() => {
    stopRingtone();
    peerConnectionsRef.current.forEach((pc) => {
      try {
        pc.close();
      } catch {
        // ignore
      }
    });
    peerConnectionsRef.current.clear();
    iceRestartingRef.current.clear();
    pendingIceCandidatesRef.current.clear();
    remoteStreamsRef.current.clear();
    setRemotePeers([]);
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      setLocalStream(null);
    }
  }, [stopRingtone]);

  const markConversationRead = useCallback(async (conversationId: string) => {
    setConversations((prev) =>
      prev.map((c) => (c.id === conversationId ? { ...c, unreadCount: 0 } : c))
    );
    try {
      await api.post(`/messages/conversations/${encodeURIComponent(conversationId)}/read`, {});
    } catch {
      // ignore non-fatal read receipt error
    }
  }, []);

  const markCallHistoryRead = useCallback(async (conversationId: string) => {
    try {
      await api.patch(
        `/messages/conversations/${encodeURIComponent(conversationId)}/calls/read`,
        {}
      );
      setConversations((prev) =>
        prev.map((conversation) =>
          conversation.id === conversationId
            ? { ...conversation, unreadCallCount: 0 }
            : conversation
        )
      );
    } catch (error) {
      console.error('Unable to mark conversation call history as read.', error);
    }
  }, []);

  const fetchConversationThread = useCallback(
    async (conversationId: string) => {
      setLoadingMessages(true);
      setMessagesError('');
      setOlderMessagesCursor(null);
      setHasOlderMessages(false);
      try {
        const conversationType = conversationsRef.current.find(
          (conversation) => conversation.id === conversationId
        )?.type;
        const shouldLoadCallHistory =
          ['direct', 'dm', 'group'].includes(String(conversationType || '').toLowerCase());
        const [msgRes, callRes] = await Promise.all([
          api.get(`/messages/conversations/${encodeURIComponent(conversationId)}/messages?limit=100`),
          shouldLoadCallHistory
            ? api
                .get(`/messages/conversations/${encodeURIComponent(conversationId)}/calls?limit=100`)
                .catch(() => null)
            : Promise.resolve(null)
        ]);
        const rawMsgs = msgRes?.data?.messages || [];
        const normalizedMsgs = Array.isArray(rawMsgs)
          ? rawMsgs
              .map(normalizeChatMessage)
              .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
          : [];
        if (activeConversationIdRef.current !== conversationId) return;
        setMessages(normalizedMsgs);
        const nextCursor =
          typeof msgRes?.data?.nextCursor === 'string' ? msgRes.data.nextCursor : null;
        setOlderMessagesCursor(nextCursor);
        setHasOlderMessages(
          Boolean(msgRes?.data?.hasMore || msgRes?.data?.has_more) && Boolean(nextCursor)
        );

        const rawCalls = callRes?.data?.calls || [];
        setCallHistory(Array.isArray(rawCalls) ? rawCalls.map(normalizeCallRecord) : []);
        if (shouldLoadCallHistory && callRes) {
          await markCallHistoryRead(conversationId);
        }
        markConversationRead(conversationId);
      } catch (err: any) {
        if (activeConversationIdRef.current === conversationId) {
          setMessagesError(err?.message || 'Unable to load conversation messages.');
        }
      } finally {
        if (activeConversationIdRef.current === conversationId) {
          setLoadingMessages(false);
        }
      }
    },
    [markCallHistoryRead, markConversationRead]
  );

  const selectConversation = useCallback(
    (conversationId: string | null) => {
      const previousConversationId = activeConversationIdRef.current;
      if (previousConversationId !== conversationId) {
        if (previousConversationId) {
          socketRef.current?.emit('conversation:leave', previousConversationId);
        }
        activeConversationIdRef.current = conversationId;
        if (conversationId && socketRef.current?.connected) {
          socketRef.current.emit('conversation:join', conversationId);
        }
      }
      setActiveConversationId(conversationId);
      if (!conversationId) {
        setMessages([]);
        setCallHistory([]);
        setHasOlderMessages(false);
        setOlderMessagesCursor(null);
        return;
      }
      setOlderMessagesCursor(null);
      setHasOlderMessages(false);
      fetchConversationThread(conversationId);
    },
    [fetchConversationThread]
  );

  const refreshConversations = useCallback(
    async ({ selectLatest = false }: { selectLatest?: boolean } = {}): Promise<Conversation[]> => {
      setLoadingConversations(true);
      setMessagesError('');
      try {
        const res = await api.get('/messages/conversations');
        const list = Array.isArray(res?.data?.conversations)
          ? res.data.conversations.map(normalizeConversation)
          : [];
        setConversations(list);

        // Seed initial presence map
        setPresenceMap((prev) => {
          const next = { ...prev };
          list.forEach((conv: Conversation) => {
            (conv.participants || []).forEach((p: any) => {
              if (p.firebaseUid) {
                next[p.firebaseUid] = {
                  isOnline: Boolean(p.isOnline),
                  lastSeenAt: p.lastSeenAt || null
                };
              }
            });
          });
          return next;
        });

        if (selectLatest && list.length && !activeConversationIdRef.current) {
          selectConversation(list[0].id);
        } else if (
          activeConversationIdRef.current &&
          !list.some((c: Conversation) => c.id === activeConversationIdRef.current)
        ) {
          selectConversation(list[0]?.id || null);
        }
        return list;
      } catch (err: any) {
        setMessagesError(err?.message || 'Unable to load conversations.');
        return [];
      } finally {
        setLoadingConversations(false);
      }
    },
    [selectConversation]
  );

  const loadOlderMessages = useCallback(async () => {
    const convId = activeConversationIdRef.current;
    if (
      !convId ||
      loadingOlderMessages ||
      !hasOlderMessages ||
      !olderMessagesCursor ||
      !messages.length
    ) return;
    setLoadingOlderMessages(true);
    try {
      const res = await api.get(
        `/messages/conversations/${encodeURIComponent(convId)}/messages?limit=100&before=${encodeURIComponent(olderMessagesCursor)}`
      );
      if (activeConversationIdRef.current !== convId) return;
      const older = Array.isArray(res?.data?.messages)
        ? res.data.messages.map(normalizeChatMessage)
        : [];
      const nextCursor =
        typeof res?.data?.nextCursor === 'string' ? res.data.nextCursor : null;
      setOlderMessagesCursor(nextCursor);
      setHasOlderMessages(
        Boolean(res?.data?.hasMore || res?.data?.has_more) && Boolean(nextCursor)
      );
      if (older.length) {
        setMessages((prev) => {
          const existingIds = new Set(prev.map((m) => m.id));
          const merged = [...older.filter((m: ChatMessage) => !existingIds.has(m.id)), ...prev];
          return merged.sort(
            (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          );
        });
      }
    } catch (err: any) {
      showDashboardToast(err?.message || 'Unable to load earlier messages.', 'error');
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [
    hasOlderMessages,
    loadingOlderMessages,
    messages.length,
    olderMessagesCursor,
    showDashboardToast
  ]);

  const sendMessage = useCallback(
    async ({
      body,
      attachments = [],
      replyToId = null,
      forwardedFrom = null
    }: {
      body: string;
      attachments?: ChatAttachment[];
      replyToId?: string | null;
      forwardedFrom?: { senderName?: string; conversationName?: string } | null;
    }): Promise<ChatMessage | null> => {
      const convId = activeConversationIdRef.current;
      if (!convId) return null;
      const clientMessageId = crypto.randomUUID();
      const replyTarget = replyToId ? messages.find((m) => m.id === replyToId) : null;
      const optimisticMsg: ChatMessage = {
        id: clientMessageId,
        clientMessageId,
        conversationId: convId,
        senderId: currentUid,
        senderFirebaseUid: currentUid,
        senderName: currentUser.name,
        senderEmail: currentUser.email,
        senderAvatar: getAvatarSource(currentUser),
        senderProfileImage: getAvatarSource(currentUser),
        body,
        attachments,
        replyToMessageId: replyToId,
        replyTo: replyTarget
          ? { id: replyTarget.id, senderName: replyTarget.senderName, body: replyTarget.body }
          : null,
        forwardedFrom,
        reactions: {},
        createdAt: new Date().toISOString(),
        optimistic: true
      };
      setMessages((prev) => [...prev, optimisticMsg]);

      try {
        const res = await api.post(
          `/messages/conversations/${encodeURIComponent(convId)}/messages`,
          {
            body,
            attachments,
            replyToId,
            forwardedFrom,
            clientMessageId
          }
        );
        const saved = res?.data?.message ? normalizeChatMessage(res.data.message) : null;
        if (saved) {
          setMessages((prev) => {
            const withoutOpt = prev.filter(
              (m) => m.clientMessageId !== clientMessageId && m.id !== saved.id
            );
            return [...withoutOpt, saved].sort(
              (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
            );
          });
          setConversations((prev) =>
            prev.map((c) =>
              c.id === convId
                ? {
                    ...c,
                    lastMessageText: saved.body || (saved.attachments?.length ? 'Attachment' : ''),
                    lastMessageAt: saved.createdAt
                  }
                : c
            )
          );
        }
        return saved;
      } catch (err: any) {
        setMessages((prev) =>
          prev.map((m) =>
            m.clientMessageId === clientMessageId ? { ...m, optimistic: false, failed: true } : m
          )
        );
        showDashboardToast(err?.message || 'Unable to send message.', 'error');
        return null;
      }
    },
    [currentUid, currentUser, messages, showDashboardToast]
  );

  const editMessage = useCallback(
    async (messageId: string, body: string) => {
      const convId = activeConversationIdRef.current;
      if (!convId) return;
      try {
        const res = await api.patch(
          `/messages/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}/edit`,
          { body }
        );
        const updated = res?.data?.message ? normalizeChatMessage(res.data.message) : null;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? updated || { ...m, body, editedAt: new Date().toISOString() }
              : m
          )
        );
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to edit message.', 'error');
      }
    },
    [showDashboardToast]
  );

  const toggleReaction = useCallback(
    async (messageId: string, emoji: string) => {
      const convId = activeConversationIdRef.current;
      if (!convId) return;
      const currentMessage = messages.find((message) => message.id === messageId);
      const previousUsers = currentMessage?.reactions?.[emoji] || [];
      const alreadyReacted = previousUsers.includes(currentUid);
      const nextUsers = alreadyReacted
        ? previousUsers.filter((uid) => uid !== currentUid)
        : [...previousUsers, currentUid];
      const versionKey = `${messageId}:${emoji}`;
      const version = (reactionVersionRef.current.get(versionKey) || 0) + 1;
      reactionVersionRef.current.set(versionKey, version);

      if (currentUid && currentMessage) {
        setMessages((previousMessages) => previousMessages.map((message) => {
          if (message.id !== messageId) return message;
          const reactions = { ...(message.reactions || {}) };
          if (nextUsers.length) reactions[emoji] = nextUsers;
          else delete reactions[emoji];
          return { ...message, reactions };
        }));
      }

      try {
        const res = await api.patch(
          `/messages/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}/reaction`,
          { emoji }
        );
        const updated = res?.data?.message ? normalizeChatMessage(res.data.message) : null;
        if (updated && !currentMessage) {
          setMessages((prev) => prev.map((m) => (m.id === messageId ? updated : m)));
        }
        if (reactionVersionRef.current.get(versionKey) === version) {
          reactionVersionRef.current.delete(versionKey);
        }
      } catch (err: any) {
        if (reactionVersionRef.current.get(versionKey) === version) {
          reactionVersionRef.current.delete(versionKey);
          setMessages((previousMessages) => previousMessages.map((message) => {
            if (message.id !== messageId) return message;
            const reactions = { ...(message.reactions || {}) };
            if (previousUsers.length) reactions[emoji] = previousUsers;
            else delete reactions[emoji];
            return { ...message, reactions };
          }));
        }
        showDashboardToast(err?.message || 'Unable to update reaction.', 'error');
      }
    },
    [currentUid, messages, showDashboardToast]
  );

  const togglePinMessage = useCallback(
    async (messageId: string, pinned: boolean) => {
      const convId = activeConversationIdRef.current;
      if (!convId) return;
      try {
        const res = await api.patch(
          `/messages/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}/pin`,
          { isPinned: pinned }
        );
        const updated = res?.data?.message ? normalizeChatMessage(res.data.message) : null;
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? updated || { ...m, isPinned: pinned } : m))
        );
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to pin message.', 'error');
      }
    },
    [showDashboardToast]
  );

  const toggleDecisionMessage = useCallback(
    async (messageId: string, isDecision: boolean) => {
      const convId = activeConversationIdRef.current;
      if (!convId) return;
      try {
        const res = await api.patch(
          `/messages/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}/decision`,
          { isDecision }
        );
        const updated = res?.data?.message ? normalizeChatMessage(res.data.message) : null;
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? updated || { ...m, isDecision } : m))
        );
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to update decision marker.', 'error');
      }
    },
    [showDashboardToast]
  );

  const deleteMessage = useCallback(
    async (messageId: string, scope: 'me' | 'everyone') => {
      const convId = activeConversationIdRef.current;
      if (!convId) return;
      try {
        await api.delete(
          `/messages/conversations/${encodeURIComponent(convId)}/messages/${encodeURIComponent(messageId)}`,
          { scope }
        );
        if (scope === 'me') {
          setMessages((prev) => prev.filter((m) => m.id !== messageId));
        } else {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === messageId
                ? { ...m, deletedForEveryone: true, body: '', attachments: [] }
                : m
            )
          );
        }
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to delete message.', 'error');
      }
    },
    [showDashboardToast]
  );

  const forwardMessage = useCallback(
    async (message: ChatMessage, targetConversationId: string) => {
      const sourceConv = conversationsRef.current.find((c) => c.id === message.conversationId);
      const clientMessageId = crypto.randomUUID();
      try {
        await api.post(
          `/messages/conversations/${encodeURIComponent(targetConversationId)}/messages`,
          {
            body: message.body,
            attachments: message.attachments || [],
            forwardedFrom: {
              senderName: message.senderName || 'Teammate',
              conversationName: sourceConv?.name || 'Conversation'
            },
            clientMessageId
          }
        );
        showDashboardToast('Message forwarded.', 'success');
        if (targetConversationId === activeConversationIdRef.current) {
          fetchConversationThread(targetConversationId);
        }
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to forward message.', 'error');
      }
    },
    [fetchConversationThread, showDashboardToast]
  );

  const createConversation = useCallback(
    async (payload: {
      projectId?: string | null;
      type: 'channel' | 'group' | 'direct' | 'dm';
      name?: string;
      linkedTaskId?: string | null;
      memberFirebaseUids: string[];
    }): Promise<Conversation | null> => {
      try {
        const type = payload.type === 'dm' ? 'direct' : payload.type;
        const actorUid = firebaseUser?.uid || currentUser.uid || '';
        const requestedProjectId = typeof payload.projectId === 'string'
          ? payload.projectId.trim()
          : '';
        const directRecipientUid = payload.memberFirebaseUids[0];
        const sharedProject = type === 'direct' && !requestedProjectId && directRecipientUid
          ? projects.find((project) => {
              const projectMemberUids = new Set([
                project.creatorFirebaseUid,
                ...(project.acceptedMembers || []).map(
                  (member) => member.firebaseUid || member.firebase_uid || member.uid
                )
              ].filter((uid): uid is string => Boolean(uid)));
              return projectMemberUids.has(actorUid) && projectMemberUids.has(directRecipientUid);
            })
          : undefined;
        const projectId = requestedProjectId || sharedProject?.projectId || undefined;
        if (type === 'direct' && !projectId) {
          showDashboardToast('You need a shared project to start a direct message.', 'info');
          return null;
        }
        const normalizedPayload = {
          ...payload,
          type,
          projectId
        };
        const res = await api.post('/messages/conversations', normalizedPayload);
        const conv = res?.data?.conversation ? normalizeConversation(res.data.conversation) : null;
        if (conv) {
          setConversations((prev) => {
            const exists = prev.some((c) => c.id === conv.id);
            return exists ? prev.map((c) => (c.id === conv.id ? conv : c)) : [conv, ...prev];
          });
          selectConversation(conv.id);

          void api.get('/messages/conversations').then((conversationsRes) => {
            const refreshedConversations = Array.isArray(conversationsRes?.data?.conversations)
              ? conversationsRes.data.conversations.map(normalizeConversation)
              : [];
            const refreshedConversation = refreshedConversations.find(
              (conversation: Conversation) => conversation.id === conv.id
            );
            if (!refreshedConversation) return;

            setConversations((previous) =>
              previous.map((conversation) =>
                conversation.id === refreshedConversation.id
                  ? refreshedConversation
                  : conversation
              )
            );
          }).catch(() => {
            // Keep the created conversation if background hydration fails.
          });
        }
        return conv;
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to create conversation.', 'error');
        return null;
      }
    },
    [currentUser.uid, firebaseUser?.uid, projects, selectConversation, showDashboardToast]
  );

  const clearConversation = useCallback(
    async (conversationId: string) => {
      try {
        await api.delete(`/messages/conversations/${encodeURIComponent(conversationId)}/messages`);
        if (activeConversationIdRef.current === conversationId) {
          setMessages([]);
          setCallHistory([]);
          setHasOlderMessages(false);
          setOlderMessagesCursor(null);
        }
        setConversations((prev) =>
          prev.map((c) =>
            c.id === conversationId ? { ...c, lastMessageText: '', unreadCount: 0 } : c
          )
        );
        showDashboardToast('Messages and calls cleared for you.', 'success');
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to clear chat.', 'error');
      }
    },
    [showDashboardToast]
  );

  const deleteConversation = useCallback(
    async (conversationId: string) => {
      try {
        await api.delete(`/messages/conversations/${encodeURIComponent(conversationId)}`);
        const remaining = conversationsRef.current.filter((c) => c.id !== conversationId);
        setConversations(remaining);
        if (activeConversationIdRef.current === conversationId) {
          selectConversation(remaining[0]?.id || null);
        }
        showDashboardToast('Conversation deleted.', 'success');
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to delete conversation.', 'error');
      }
    },
    [selectConversation, showDashboardToast]
  );

  const deleteChannel = useCallback(
    async (conversationId: string) => {
      try {
        await api.delete(`/messages/conversations/${encodeURIComponent(conversationId)}/channel`);
        const remaining = conversationsRef.current.filter((conversation) => conversation.id !== conversationId);
        setConversations(remaining);
        if (activeConversationIdRef.current === conversationId) {
          selectConversation(remaining[0]?.id || null);
        }
        showDashboardToast('Channel deleted.', 'success');
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to delete channel.', 'error');
      }
    },
    [selectConversation, showDashboardToast]
  );

  const addConversationMembers = useCallback(
    async (conversationId: string, memberFirebaseUids: string[]) => {
      try {
        const res = await api.post(
          `/messages/conversations/${encodeURIComponent(conversationId)}/members`,
          { memberFirebaseUids }
        );
        const rawConversation = res?.data?.conversation;
        if (rawConversation) {
          const updated = normalizeConversation(rawConversation);
          setConversations((previous) => previous.map((conversation) =>
            conversation.id === conversationId ? updated : conversation
          ));
        }
        showDashboardToast('Members added to channel.', 'success');
        return true;
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to add channel members.', 'error');
        return false;
      }
    },
    [showDashboardToast]
  );

  const joinConversation = useCallback(
    async (conversationId: string) => {
      try {
        const res = await api.post(
          `/messages/conversations/${encodeURIComponent(conversationId)}/join`,
          {}
        );
        const rawConversation = res?.data?.conversation;
        if (!rawConversation) return false;
        const joinedConversation = normalizeConversation(rawConversation);
        setConversations((previous) => {
          const exists = previous.some((conversation) => conversation.id === conversationId);
          return exists
            ? previous.map((conversation) => conversation.id === conversationId ? joinedConversation : conversation)
            : [joinedConversation, ...previous];
        });
        selectConversation(conversationId);
        showDashboardToast('Joined conversation.', 'success');
        return true;
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to join conversation.', 'error');
        return false;
      }
    },
    [selectConversation, showDashboardToast]
  );

  const catchUpConversation = useCallback(async (conversationId: string) => {
    try {
      const response = await api.post(
        `/messages/conversations/${encodeURIComponent(conversationId)}/catch-up`,
        {}
      );
      if (!response?.data?.hasSummary || !response?.data?.summaryId || !response?.data?.summary) {
        showDashboardToast('There are no new messages to catch up on.', 'info');
        return null;
      }
      return {
        summaryId: String(response.data.summaryId),
        summary: String(response.data.summary)
      };
    } catch (error: any) {
      showDashboardToast(error?.message || 'Unable to catch up on this conversation.', 'error');
      return null;
    }
  }, [showDashboardToast]);

  const restorePendingCatchUpSummary = useCallback(async (conversationId: string) => {
    try {
      const response = await api.get(
        `/messages/conversations/${encodeURIComponent(conversationId)}/catch-up/pending`
      );
      if (!response?.data?.hasSummary || !response?.data?.summaryId || !response?.data?.summary) {
        return null;
      }
      return {
        summaryId: String(response.data.summaryId),
        summary: String(response.data.summary)
      };
    } catch {
      return null;
    }
  }, []);

  const shareCatchUpSummary = useCallback(async (conversationId: string, summaryId: string) => {
    try {
      const response = await api.post(
        `/messages/conversations/${encodeURIComponent(conversationId)}/catch-up/share`,
        { summaryId }
      );
      const rawMessage = response?.data?.message;
      if (!rawMessage) throw new Error('The shared summary was not returned by the server.');
      const botMessage = normalizeChatMessage(rawMessage);
      setMessages((previous) => {
        if (previous.some((message) => message.id === botMessage.id)) return previous;
        if (activeConversationIdRef.current !== conversationId) return previous;
        return [...previous, botMessage].sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
      });
      setConversations((previous) => previous.map((conversation) =>
        conversation.id === conversationId
          ? { ...conversation, lastMessageText: botMessage.body, lastMessageAt: botMessage.createdAt }
          : conversation
      ));
      showDashboardToast('Catch Me Up summary shared to the conversation.', 'success');
      return true;
    } catch (error: any) {
      showDashboardToast(error?.message || 'Unable to share the Catch Me Up summary.', 'error');
      return false;
    }
  }, [showDashboardToast]);

  const linkTaskToMessage = useCallback(
    (messageId: string, taskId: string, taskTitle?: string) => {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? { ...m, linkedTaskId: taskId, linkedTaskTitle: taskTitle || m.linkedTaskTitle }
            : m
        )
      );
    },
    []
  );

  // ==================== WEBRTC PEER SIGNALING ====================

  const getIceServersForCall = useCallback((call?: NormalizedCallRecord | null) => {
    if (call?.iceServers?.length) return call.iceServers;
    return DEFAULT_ICE_SERVERS;
  }, []);

  const emitCallSignal = useCallback((
    payload: {
      conversationId: string;
      callId: string;
      targetUid: string;
      signal:
        | { type: 'offer' | 'answer'; sdp: string }
        | { type: 'candidate'; candidate: RTCIceCandidateInit };
    }
  ) => new Promise<void>((resolve, reject) => {
    const socket = socketRef.current;
    if (!socket?.connected) {
      reject(new Error('Call signaling is disconnected.'));
      return;
    }
    const timeout = window.setTimeout(() => {
      reject(new Error('Call signaling timed out.'));
    }, 10000);
    socket.emit('call:signal', payload, (response: any) => {
      window.clearTimeout(timeout);
      if (response?.success) {
        resolve();
      } else {
        reject(new Error(response?.message || 'The call signal was rejected.'));
      }
    });
  }), []);

  const syncRemotePeersState = useCallback(() => {
    const call = activeCallRef.current?.call;
    const peers: RemotePeerMedia[] = [];
    const seen = new Set<string>();

    (call?.participants || []).forEach((p) => {
      if (!p.firebaseUid || p.firebaseUid === currentUid) return;
      seen.add(p.firebaseUid);
      peers.push({
        firebaseUid: p.firebaseUid,
        name: p.name,
        initials: p.initials,
        profileImage: p.profileImage,
        stream: remoteStreamsRef.current.get(p.firebaseUid) || null,
        isMuted: p.isMuted,
        isCameraOff: p.isCameraOff,
        connectionState: peerConnectionsRef.current.get(p.firebaseUid)?.connectionState
      });
    });

    remoteStreamsRef.current.forEach((stream, uid) => {
      if (uid === currentUid || seen.has(uid)) return;
      const mate = teammatesRef.current.find((t) => t.firebaseUid === uid);
      peers.push({
        firebaseUid: uid,
        name: mate?.name || 'Participant',
        initials: mate?.initials || 'TM',
        profileImage: mate?.profileImage,
        stream,
        connectionState: peerConnectionsRef.current.get(uid)?.connectionState
      });
    });

    setRemotePeers(peers);
  }, [currentUid]);

  const createPeerConnection = useCallback(
    async (remoteUid: string, shouldOffer: boolean) => {
      const existing = peerConnectionsRef.current.get(remoteUid);
      if (existing) {
        return existing;
      }

      const iceServers = getIceServersForCall(activeCallRef.current?.call);
      const pc = new RTCPeerConnection({ iceServers });
      peerConnectionsRef.current.set(remoteUid, pc);

      if (localStreamRef.current) {
        localStreamRef.current.getTracks().forEach((track) => {
          const sender = pc.addTrack(track, localStreamRef.current!);
          if (track.kind === 'video') {
            const parameters = sender.getParameters();
            parameters.encodings = [{ ...(parameters.encodings?.[0] || {}), maxBitrate: 700_000 }];
            void sender.setParameters(parameters).catch(() => {});
          }
        });
      }

      pc.onicecandidate = (event) => {
        const call = activeCallRef.current?.call;
        if (event.candidate && call?.callId && call.conversationId) {
          void emitCallSignal({
            conversationId: call.conversationId,
            callId: call.callId,
            targetUid: remoteUid,
            signal: { type: 'candidate', candidate: event.candidate.toJSON() }
          }).catch((error) => {
            console.error('Unable to deliver WebRTC ICE candidate:', error);
          });
        }
      };

      pc.ontrack = (event) => {
        const stream = event.streams?.[0] || new MediaStream([event.track]);
        remoteStreamsRef.current.set(remoteUid, stream);
        syncRemotePeersState();
      };

      pc.onconnectionstatechange = () => {
        syncRemotePeersState();
        if (pc.connectionState === 'connected') {
          iceRestartingRef.current.delete(remoteUid);
          setActiveCall((prev) =>
            prev
              ? {
                  ...prev,
                  startedAtMs: prev.startedAtMs || Date.now(),
                  statusText: 'Connected'
                }
              : null
          );
          stopRingtone();
        } else if (pc.connectionState === 'failed' && !iceRestartingRef.current.has(remoteUid)) {
          const call = activeCallRef.current?.call;
          const isGroupCall = String(call?.conversationType || '').toLowerCase() === 'group';
          const shouldOffer = isGroupCall
            ? currentUid.localeCompare(remoteUid) < 0
            : call?.initiatorUid === currentUid;
          if (!shouldOffer) return;

          iceRestartingRef.current.add(remoteUid);
          pc.restartIce();
          pc.createOffer({ iceRestart: true })
            .then(async (offer) => {
              await pc.setLocalDescription(offer);
              const localDescription = pc.localDescription;
              if (!call || !localDescription?.sdp) {
                throw new Error('The ICE restart offer is incomplete.');
              }
              await emitCallSignal({
                conversationId: call.conversationId,
                callId: call.callId,
                targetUid: remoteUid,
                signal: { type: 'offer', sdp: localDescription.sdp }
              });
            })
            .catch((error) => {
              console.error('Unable to restart call media connection:', error);
              setCallError('The call connection was interrupted. Try leaving and rejoining.');
              iceRestartingRef.current.delete(remoteUid);
            });
        }
      };

      if (shouldOffer) {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          const call = activeCallRef.current?.call;
          const localDescription = pc.localDescription;
          if (!call || !localDescription?.sdp) {
            throw new Error('The WebRTC offer is incomplete.');
          }
          await emitCallSignal({
            conversationId: call.conversationId,
            callId: call.callId,
            targetUid: remoteUid,
            signal: { type: 'offer', sdp: localDescription.sdp }
          });
        } catch (error) {
          if (peerConnectionsRef.current.get(remoteUid) === pc) {
            peerConnectionsRef.current.delete(remoteUid);
          }
          pc.close();
          remoteStreamsRef.current.delete(remoteUid);
          pendingIceCandidatesRef.current.delete(remoteUid);
          iceRestartingRef.current.delete(remoteUid);
          syncRemotePeersState();
          throw error;
        }
      }

      return pc;
    },
    [currentUid, emitCallSignal, getIceServersForCall, stopRingtone, syncRemotePeersState]
  );

  const connectDirectCallPeer = useCallback((
    call: NormalizedCallRecord,
    acceptedOnly: boolean,
    shouldOffer = true
  ) => {
    const participant = call.participants.find((item) =>
      item.firebaseUid !== currentUid && (!acceptedOnly || item.status === 'accepted')
    );
    if (participant?.firebaseUid) {
      if (peerConnectionsRef.current.has(participant.firebaseUid)) return;
      createPeerConnection(participant.firebaseUid, shouldOffer).catch((error) => {
        console.error('Unable to establish direct call connection:', error);
        setCallError('Unable to establish the call connection. Please try again.');
      });
    }
  }, [createPeerConnection, currentUid]);

  const connectGroupCallPeers = useCallback((call: NormalizedCallRecord, acceptedOnly: boolean) => {
    call.participants
      .filter((item) =>
        item.firebaseUid !== currentUid && (!acceptedOnly || item.status === 'accepted')
      )
      .forEach((participant) => {
        if (peerConnectionsRef.current.has(participant.firebaseUid)) return;
        const shouldOffer = currentUid.localeCompare(participant.firebaseUid) < 0;
        createPeerConnection(participant.firebaseUid, shouldOffer).catch((error) => {
          console.error('Unable to establish group call connection:', error);
          setCallError('Unable to establish the call connection. Please try again.');
        });
      });
  }, [createPeerConnection, currentUid]);

  const connectCallPeers = useCallback((
    call: NormalizedCallRecord,
    acceptedOnly: boolean,
    directShouldOffer = true
  ) => {
    if (String(call.conversationType || '').toLowerCase() === 'group') {
      connectGroupCallPeers(call, acceptedOnly);
    } else {
      connectDirectCallPeer(call, acceptedOnly, directShouldOffer);
    }
  }, [connectDirectCallPeer, connectGroupCallPeers]);

  const acquireLocalMedia = useCallback(async (callType: 'audio' | 'video'): Promise<MediaStream> => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Your browser does not allow microphone or camera access here.');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video:
        callType === 'video'
          ? {
              width: { ideal: 640 },
              height: { ideal: 360 },
              frameRate: { ideal: 24, max: 30 }
            }
          : false
    });
    setLocalStream(stream);
    localStreamRef.current = stream;
    return stream;
  }, []);

  const joinCallRoomSocket = useCallback((callId: string) => {
    return new Promise<{
      participants: NormalizedCallParticipant[];
      iceServers: RTCIceServer[];
    }>((resolve, reject) => {
      const socket = socketRef.current;
      if (!socket) {
        reject(new Error('Call signaling is unavailable.'));
        return;
      }
      const timeout = window.setTimeout(() => {
        reject(new Error('Unable to connect to the call. Please try again.'));
      }, 10000);
      socket.emit('call:join', callId, (response: any) => {
        window.clearTimeout(timeout);
        if (response?.success) {
          resolve({
            participants: normalizeCallRecord({ callId, participants: response.participants }).participants,
            iceServers: Array.isArray(response.iceServers) ? response.iceServers : []
          });
        } else {
          reject(new Error(response?.message || 'Unable to join the call.'));
        }
      });
    });
  }, []);

  const startCall = useCallback(
    async (callType: 'audio' | 'video', targetConv?: Conversation | null) => {
      const conv = targetConv || activeConversation;
      if (!conv) {
        setCallError('Select a conversation before starting a call.');
        return;
      }
      if (activeCallRef.current || startingCall) return;
      setCallError('');
      setIncomingCall(null);
      setStartingCall({ callType, conversationName: conv.name || 'Team call' });
      startRingback();

      let createdCall: NormalizedCallRecord | null = null;
      try {
        await acquireLocalMedia(callType);
        let targetConvId = conv.id;
        let res: any;
        try {
          res = await api.post(
            `/messages/conversations/${encodeURIComponent(targetConvId)}/calls`,
            { callType }
          );
        } catch (err: any) {
          if (err?.status === 404 && (conv.type === 'direct' || conv.type === 'dm')) {
            const partner = (conv.participants || []).find((p) => p.firebaseUid !== currentUid);
            if (partner?.firebaseUid) {
              const recreated = await api.post('/messages/conversations', {
                type: 'direct',
                projectId: conv.projectId || null,
                memberFirebaseUids: [partner.firebaseUid]
              });
              const nextConv = recreated?.data?.conversation;
              if (nextConv?.conversation_id || nextConv?.id) {
                targetConvId = String(nextConv.conversation_id || nextConv.id);
                res = await api.post(
                  `/messages/conversations/${encodeURIComponent(targetConvId)}/calls`,
                  { callType }
                );
                await refreshConversations();
                selectConversation(targetConvId);
              } else {
                throw err;
              }
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }

        createdCall = normalizeCallRecord(res?.data?.call || res?.call || {});
        setStartingCall(null);
        setActiveCall({
          call: createdCall,
          isOutgoing: true,
          startedAtMs: null,
          elapsedSeconds: 0,
          isMuted: false,
          isCameraOff: callType !== 'video',
          statusText: 'Ringing…',
          canInvite: createdCall.participants.length < 4
        });
        const joined = await joinCallRoomSocket(createdCall.callId);
        const refreshedCall = {
          ...createdCall,
          participants: joined.participants,
          iceServers: createdCall.iceServers?.length ? createdCall.iceServers : joined.iceServers
        };
        setActiveCall((previous) => previous
          ? { ...previous, call: refreshedCall }
          : null);
        connectCallPeers(refreshedCall, true, true);
      } catch (err: any) {
        cleanupWebRtc();
        setActiveCall(null);
        setStartingCall(null);
        if (createdCall) {
          try {
            await api.post(
              `/messages/conversations/${encodeURIComponent(createdCall.conversationId)}/calls/${encodeURIComponent(createdCall.callId)}/end`,
              {}
            );
          } catch (cleanupError) {
            console.error('Unable to cancel call after signaling setup failed:', cleanupError);
          }
        }
        setCallError(err?.message || 'Unable to start the call.');
      }
    },
    [
      acquireLocalMedia,
      activeConversation,
      cleanupWebRtc,
      currentUid,
      connectCallPeers,
      joinCallRoomSocket,
      refreshConversations,
      selectConversation,
      startRingback,
      startingCall
    ]
  );

  const acceptIncomingCall = useCallback(async () => {
    const incoming = incomingCallRef.current;
    if (!incoming) return;
    stopRingtone();
    setCallError('');
    let acceptedCallId: string | null = null;
    try {
      await acquireLocalMedia(incoming.callType);
      const res = await api.post(
        `/messages/conversations/${encodeURIComponent(incoming.conversationId)}/calls/${encodeURIComponent(incoming.callId)}/accept`,
        {}
      );
      acceptedCallId = incoming.callId;
      const responseCall = res?.data?.call;
      const call = normalizeCallRecord({
        ...incoming,
        ...(responseCall || {}),
        ice_servers: responseCall?.ice_servers || res?.data?.ice_servers,
        status: 'accepted',
        participants: responseCall?.participants || res?.data?.participants || incoming.participants
      });
      setIncomingCall(null);
      setActiveCall({
        call,
        isOutgoing: false,
        startedAtMs: Date.now(),
        elapsedSeconds: 0,
        isMuted: false,
        isCameraOff: call.callType !== 'video',
        statusText: 'Connecting…',
        canInvite: call.participants.length < 4
      });
      const joined = await joinCallRoomSocket(call.callId);
      const connectedCall = {
        ...call,
        iceServers: call.iceServers?.length ? call.iceServers : joined.iceServers,
        participants: joined.participants.length ? joined.participants : call.participants
      };
      setActiveCall((previous) => previous
        ? { ...previous, call: connectedCall }
        : null);
      connectCallPeers(connectedCall, true, false);
    } catch (err: any) {
      cleanupWebRtc();
      setIncomingCall(null);
      try {
        await api.post(`/messages/calls/${encodeURIComponent(incoming.callId)}/leave`, {});
      } catch (leaveError) {
        if (acceptedCallId === null && isMissingCallParticipantError(leaveError)) {
          try {
            await api.post(
              `/messages/conversations/${encodeURIComponent(incoming.conversationId)}/calls/${encodeURIComponent(incoming.callId)}/decline`,
              {}
            );
          } catch (cleanupError) {
            console.error('Unable to release call invitation after accepting failed:', {
              callId: incoming.callId,
              cleanupError
            });
          }
        } else {
          console.error('Unable to leave the call after call acceptance failed:', {
            callId: incoming.callId,
            leaveError
          });
        }
      }
      setCallError(err?.message || 'Unable to answer the call.');
    }
  }, [acquireLocalMedia, cleanupWebRtc, connectCallPeers, joinCallRoomSocket, stopRingtone]);

  const declineIncomingCall = useCallback(async () => {
    const incoming = incomingCallRef.current;
    if (!incoming) return;
    stopRingtone();
    cleanupWebRtc();
    setActiveCall(null);
    setIncomingCall(null);
    try {
      await api.post(
        `/messages/conversations/${encodeURIComponent(incoming.conversationId)}/calls/${encodeURIComponent(incoming.callId)}/decline`,
        {}
      );
    } catch (error: unknown) {
      if (isInactiveCallError(error)) return;
      showDashboardToast(
        error instanceof Error ? error.message : 'Unable to tell other participants you declined.',
        'error'
      );
    }
  }, [cleanupWebRtc, showDashboardToast, stopRingtone]);

  const joinOngoingCall = useCallback(
    async (targetCall: NormalizedCallRecord) => {
      if (activeCallRef.current) return;
      setCallError('');
      let joinedCallId: string | null = null;
      try {
        await acquireLocalMedia(targetCall.callType);
        const res = await api.post(
          `/messages/conversations/${encodeURIComponent(targetCall.conversationId)}/calls/${encodeURIComponent(targetCall.callId)}/join`,
          {}
        );
        joinedCallId = targetCall.callId;
        const call = normalizeCallRecord({
          ...targetCall,
          ...(res?.data?.call || {}),
          ice_servers: res?.data?.ice_servers || res?.data?.call?.ice_servers,
          participants: res?.data?.participants || res?.data?.call?.participants || targetCall.participants
        });
        setIncomingCall(null);
        setActiveCall({
          call,
          isOutgoing: false,
          startedAtMs: Date.now(),
          elapsedSeconds: 0,
          isMuted: false,
          isCameraOff: call.callType !== 'video',
          statusText: 'Connected',
          canInvite: call.participants.length < 4
        });
        const joined = await joinCallRoomSocket(call.callId);
        const connectedCall = {
          ...call,
          iceServers: call.iceServers?.length ? call.iceServers : joined.iceServers,
          participants: joined.participants.length ? joined.participants : call.participants
        };
        setActiveCall((previous) => previous
          ? { ...previous, call: connectedCall }
          : null);
        connectCallPeers(connectedCall, true, connectedCall.initiatorUid === currentUid);
      } catch (err: any) {
        cleanupWebRtc();
        setActiveCall(null);
        try {
          await api.post(`/messages/calls/${encodeURIComponent(targetCall.callId)}/leave`, {});
        } catch (leaveError) {
          if (joinedCallId === null && isMissingCallParticipantError(leaveError)) {
            try {
              await api.post(
                `/messages/conversations/${encodeURIComponent(targetCall.conversationId)}/calls/${encodeURIComponent(targetCall.callId)}/decline`,
                {}
              );
            } catch (cleanupError) {
              console.error('Unable to decline a call after joining failed:', {
                callId: targetCall.callId,
                leaveError,
                cleanupError
              });
            }
          } else {
            console.error('Unable to leave call after joining failed:', {
              callId: joinedCallId || targetCall.callId,
              leaveError
            });
          }
        }
        setCallError(err?.message || 'Unable to join the call.');
      }
    },
    [acquireLocalMedia, cleanupWebRtc, connectCallPeers, currentUid, joinCallRoomSocket]
  );

  const hangUpCall = useCallback(async () => {
    const cur = activeCallRef.current;
    if (!cur) return;
    const { call } = cur;
    socketRef.current?.emit('call:leave', call.callId);
    cleanupWebRtc();
    setActiveCall(null);
    try {
      const otherCount = call.participants.filter((participant) =>
        participant.firebaseUid !== currentUid &&
        ['ringing', 'accepted'].includes(String(participant.status || 'ringing'))
      ).length;
      if (call.status === 'ringing' || otherCount <= 1) {
        await api.post(
          `/messages/conversations/${encodeURIComponent(call.conversationId)}/calls/${encodeURIComponent(call.callId)}/end`,
          {}
        );
      } else {
        await api.post(`/messages/calls/${encodeURIComponent(call.callId)}/leave`, {});
      }
      if (activeConversationIdRef.current === call.conversationId) {
        fetchConversationThread(call.conversationId);
      }
    } catch (error: unknown) {
      if (isInactiveCallError(error)) {
        if (activeConversationIdRef.current === call.conversationId) {
          void fetchConversationThread(call.conversationId);
        }
        return;
      }
      showDashboardToast(
        error instanceof Error
          ? error.message
          : 'Could not notify other participants that you left the call.',
        'error'
      );
    }
  }, [cleanupWebRtc, currentUid, fetchConversationThread, showDashboardToast]);

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    setActiveCall((prev) => {
      if (!prev) return null;
      const nextMuted = !prev.isMuted;
      stream.getAudioTracks().forEach((track) => {
        track.enabled = !nextMuted;
      });
      return { ...prev, isMuted: nextMuted };
    });
  }, []);

  const toggleCamera = useCallback(async () => {
    const stream = localStreamRef.current;
    const prevSession = activeCallRef.current;
    if (!stream || !prevSession) return;
    const videoTracks = stream.getVideoTracks();
    if (videoTracks.length) {
      const nextOff = !prevSession.isCameraOff;
      videoTracks.forEach((track) => {
        track.enabled = !nextOff;
      });
      setActiveCall((prev) => (prev ? { ...prev, isCameraOff: nextOff } : null));
    } else if (prevSession.isCameraOff) {
      try {
        const camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
        const newTrack = camStream.getVideoTracks()[0];
        if (newTrack) {
          stream.addTrack(newTrack);
          peerConnectionsRef.current.forEach((pc) => {
            pc.addTrack(newTrack, stream);
          });
          setLocalStream(new MediaStream(stream.getTracks()));
          setActiveCall((prev) => (prev ? { ...prev, isCameraOff: false } : null));
        }
      } catch {
        showDashboardToast('Unable to access camera.', 'error');
      }
    }
  }, [showDashboardToast]);

  const inviteToCall = useCallback(
    async (participantUids: string[]) => {
      const cur = activeCallRef.current;
      if (!cur || !participantUids.length) return;
      try {
        const res = await api.post(
          `/messages/conversations/${encodeURIComponent(cur.call.conversationId)}/calls/${encodeURIComponent(cur.call.callId)}/invite`,
          {
            projectId: cur.call.projectId || null,
            participantFirebaseUids: participantUids
          }
        );
        const updatedCall = res?.data?.call ? normalizeCallRecord(res.data.call) : null;
        if (updatedCall) {
          setActiveCall((prev) =>
            prev
              ? {
                  ...prev,
                  call: updatedCall,
                  canInvite: updatedCall.participants.length < 4
                }
              : null
          );
        }
        showDashboardToast('Call invitation sent.', 'success');
      } catch (err: any) {
        showDashboardToast(err?.message || 'Unable to invite teammates.', 'error');
      }
    },
    [showDashboardToast]
  );

  useEffect(() => {
    const expiringCall = incomingCall || activeCall?.call;
    if (!expiringCall) return;
    const ringingParticipants = expiringCall.participants.filter(
      (participant) => participant.status === 'ringing'
    );
    const personalInvite = ringingParticipants.find(
      (participant) => participant.firebaseUid === currentUid
    );
    const pendingInvite = personalInvite || ringingParticipants
      .filter((participant) => participant.invitedAt)
      .sort((a, b) => new Date(a.invitedAt || '').getTime() - new Date(b.invitedAt || '').getTime())[0];
    const invitedAt = pendingInvite?.invitedAt || expiringCall.participantInvitedAt;
    const expiresAt = invitedAt
      ? new Date(invitedAt).getTime() + CALL_RING_DURATION_MS
      : new Date(expiringCall.status === 'ringing' ? expiringCall.ringExpiresAt || '' : '').getTime();
    if (!ringingParticipants.length && expiringCall.participantStatus !== 'ringing') return;
    if (!Number.isFinite(expiresAt)) return;

    const callId = expiringCall.callId;
    const conversationId = expiringCall.conversationId;
    const timer = window.setTimeout(() => {
      stopRingtone();
      api.get(`/messages/conversations/${encodeURIComponent(conversationId)}/calls?limit=100`)
        .then((response) => {
          const calls: NormalizedCallRecord[] = Array.isArray(response?.data?.calls)
            ? response.data.calls.map(normalizeCallRecord)
            : [];
          const refreshedCall = calls.find((call) => call.callId === callId);
          if (activeConversationIdRef.current === conversationId) {
            setCallHistory(calls);
          }
          const currentParticipant = refreshedCall?.participants.find(
            (participant) => participant.firebaseUid === currentUid
          );
          if (incomingCallRef.current?.callId === callId &&
            refreshedCall?.participantStatus !== 'ringing' &&
            currentParticipant?.status !== 'ringing') {
            setIncomingCall(null);
          }
          if (activeCallRef.current?.call.callId === callId && refreshedCall) {
            if (['ended', 'missed', 'declined'].includes(refreshedCall.status)) {
              cleanupWebRtc();
              setActiveCall(null);
            } else {
              setActiveCall((previous) => previous
                ? { ...previous, call: refreshedCall }
                : null);
            }
          }
        })
        .catch((error) => {
          console.error('Unable to verify call expiry:', error);
          if (incomingCallRef.current?.callId === callId) setIncomingCall(null);
          if (activeCallRef.current?.call.callId === callId &&
            activeCallRef.current.call.status === 'ringing') {
            cleanupWebRtc();
            setActiveCall(null);
            setCallError('The call timed out, but the server could not confirm its final status.');
          }
        });
    }, Math.max(0, expiresAt - Date.now()) + 50);

    return () => window.clearTimeout(timer);
  }, [
    activeCall?.call,
    cleanupWebRtc,
    currentUid,
    incomingCall,
    stopRingtone
  ]);

  // Elapsed timer for active call
  useEffect(() => {
    if (!activeCall || !['active', 'accepted'].includes(activeCall.call.status) || !activeCall.startedAtMs) return;
    const timer = window.setInterval(() => {
      setActiveCall((prev) => {
        if (!prev || !prev.startedAtMs) return prev;
        return {
          ...prev,
          elapsedSeconds: Math.max(0, Math.floor((Date.now() - prev.startedAtMs) / 1000))
        };
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [activeCall?.call.status, activeCall?.startedAtMs]);

  // Initial load + Presence Heartbeat + Socket.IO connection
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    let cancelled = false;
    let presenceTimer: number | null = null;
    let tokenRefreshedOnce = false;

    refreshConversations({ selectLatest: true }).catch(() => {});

    const sendPresence = (isOnline: boolean) => {
      if (!firebaseUser) return;
      api.post('/messages/presence', { isOnline }).catch(() => {});
    };

    sendPresence(true);
    presenceTimer = window.setInterval(() => {
      if (!cancelled) sendPresence(true);
    }, 25000);

    const handlePageHide = () => sendPresence(false);
    window.addEventListener('pagehide', handlePageHide);

    (async () => {
      try {
        await loadSocketIoClient();
        if (cancelled || !window.io) return;
        const token = await firebaseUser.getIdToken();
        if (cancelled) return;
        const socket = window.io(apiBaseUrl, {
          auth: { token },
          autoConnect: false,
          reconnection: true,
          reconnectionAttempts: Infinity,
          transports: ['polling', 'websocket'],
          tryAllTransports: true
        });
        socketRef.current = socket;

        socket.on('connect', () => {
          const conversationId = activeConversationIdRef.current;
          if (conversationId) socket.emit('conversation:join', conversationId);
          const currentCall = activeCallRef.current;
          if (currentCall?.call.participants.some((participant) =>
            participant.firebaseUid === firebaseUser.uid && participant.status === 'accepted'
          )) {
            joinCallRoomSocket(currentCall.call.callId)
              .then((joined) => {
                if (activeCallRef.current?.call.callId !== currentCall.call.callId) return;
                const refreshedCall = {
                  ...currentCall.call,
                  participants: joined.participants,
                  iceServers: currentCall.call.iceServers?.length
                    ? currentCall.call.iceServers
                    : joined.iceServers
                };
                setActiveCall((previous) => previous
                  ? { ...previous, call: refreshedCall }
                  : null);
                connectCallPeers(
                  refreshedCall,
                  true,
                  refreshedCall.initiatorUid === firebaseUser.uid
                );
              })
              .catch((error) => {
                console.error('Unable to rejoin call signaling after reconnect:', error);
              });
          }
        });

        socket.on('connect_error', async (err: any) => {
          if (!tokenRefreshedOnce && /auth|token|expired/i.test(String(err?.message || ''))) {
            tokenRefreshedOnce = true;
            try {
              const freshToken = await firebaseUser.getIdToken(true);
              socket.auth = { token: freshToken };
              socket.connect();
            } catch {
              // ignore
            }
          }
        });

        socket.on('presence:updated', (payload: any) => {
          const uid = String(payload?.firebaseUid || payload?.firebase_uid || '');
          if (!uid) return;
          const incomingOnline = payload.isOnline ?? payload.is_online;
          setPresenceMap((prev) => ({
            ...prev,
            [uid]: {
              isOnline: typeof incomingOnline === 'boolean'
                ? incomingOnline
                : Boolean(prev[uid]?.isOnline),
              lastSeenAt: payload.lastSeenAt ?? payload.last_seen_at ?? prev[uid]?.lastSeenAt ?? null
            }
          }));
        });

        socket.on('conversation:created', (payload: any) => {
          const raw = payload?.conversation || payload;
          if (!raw) return;
          const conv = normalizeConversation(raw);
          setConversations((prev) =>
            prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev]
          );
        });

        socket.on('conversation:updated', (payload: any) => {
          const raw = payload?.conversation || payload;
          if (!raw) return;
          const conv = normalizeConversation(raw);
          setConversations((prev) => {
            const exists = prev.some((c) => c.id === conv.id);
            const updated = exists ? prev.map((c) => (c.id === conv.id ? conv : c)) : [conv, ...prev];
            return updated.sort(
              (a, b) =>
                new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime()
            );
          });
        });

        socket.on('conversation:deleted', (payload: any) => {
          const cid = String(payload?.conversationId || payload?.conversation_id || '');
          if (!cid) return;
          setConversations((prev) => prev.filter((c) => c.id !== cid));
          if (activeConversationIdRef.current === cid) {
            selectConversation(null);
          }
        });

        socket.on('conversation:cleared', (payload: any) => {
          const cid = String(payload?.conversationId || payload?.conversation_id || '');
          if (cid && activeConversationIdRef.current === cid) {
            setMessages([]);
            setCallHistory([]);
            setHasOlderMessages(false);
            setOlderMessagesCursor(null);
          }
        });

        socket.on('message:unread', (payload: any) => {
          const conversationId = String(payload?.conversation_id || payload?.conversationId || '');
          const senderUid = String(payload?.sender_firebase_uid || payload?.senderFirebaseUid || '');
          const messageKey = String(payload?.client_message_id || payload?.message_id || '');
          if (!conversationId || !messageKey || senderUid === firebaseUser.uid) return;

          const viewingThisThread =
            activeViewRef.current === 'Messages' && activeConversationIdRef.current === conversationId;
          if (viewingThisThread || seenUnreadMessageIdsRef.current.has(messageKey)) return;
          seenUnreadMessageIdsRef.current.add(messageKey);

          setConversations((prev) => {
            let foundConversation = false;
            const next = prev.map((conversation) => {
              if (conversation.id !== conversationId) return conversation;
              foundConversation = true;
              return {
                ...conversation,
                lastMessageText: String(payload?.body || (payload?.has_attachments ? 'Attachment' : '')),
                lastMessageAt: String(payload?.created_at || new Date().toISOString()),
                unreadCount: (Number(conversation.unreadCount) || 0) + 1
              };
            });
            if (!foundConversation) {
              refreshConversations({ selectLatest: false }).catch(() => {});
            }
            return next.sort(
              (a, b) =>
                new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime()
            );
          });
        });

        socket.on('message:created', (payload: any) => {
          const msg = normalizeChatMessage(payload?.message || payload);
          const convId = msg.conversationId;
          const viewingThisThread =
            activeViewRef.current === 'Messages' && activeConversationIdRef.current === convId;

          if (activeConversationIdRef.current === convId) {
            setMessages((prev) => {
              const filtered = prev.filter(
                (m) =>
                  m.id !== msg.id &&
                  (!msg.clientMessageId || m.clientMessageId !== msg.clientMessageId)
              );
              return [...filtered, msg].sort(
                (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
              );
            });
          }

          const unreadKey = msg.clientMessageId || msg.id;
          const shouldIncrementUnread =
            !viewingThisThread &&
            msg.senderFirebaseUid !== firebaseUser.uid &&
            Boolean(unreadKey) &&
            !seenUnreadMessageIdsRef.current.has(unreadKey);
          if (shouldIncrementUnread) {
            seenUnreadMessageIdsRef.current.add(unreadKey);
            setMessagesUnreadCount((prevCount) => prevCount + 1);
          }

          setConversations((prev) => {
            let foundConversation = false;
            const next = prev.map((c) => {
              if (c.id !== convId) return c;
              foundConversation = true;
              return {
                ...c,
                lastMessageText: msg.body || (msg.attachments?.length ? 'Attachment' : ''),
                lastMessageAt: msg.createdAt,
                unreadCount:
                  viewingThisThread || msg.senderFirebaseUid === firebaseUser.uid
                    ? 0
                    : (Number(c.unreadCount) || 0) + 1
              };
            });
            if (!foundConversation) {
              refreshConversations({ selectLatest: false }).catch(() => {});
            }
            return next.sort(
              (a, b) =>
                new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime()
            );
          });

          if (viewingThisThread && msg.senderFirebaseUid !== firebaseUser.uid) {
            markConversationRead(convId);
          }
        });

        socket.on('message:updated', (payload: any) => {
          const msg = normalizeChatMessage(payload?.message || payload);
          if (activeConversationIdRef.current === msg.conversationId) {
            setMessages((prev) => prev.map((m) => (m.id === msg.id ? msg : m)));
          }
        });

        socket.on('message:read', (payload: any) => {
          const conversationId = String(payload?.conversation_id || payload?.conversationId || '');
          const readerUid = String(payload?.firebase_uid || payload?.firebaseUid || '');
          if (!conversationId || !readerUid || readerUid === firebaseUser.uid) return;
          const readAt = String(payload?.read_at || payload?.readAt || new Date().toISOString());
          setMessages((prev) =>
            prev.map((message) => {
              if (
                message.conversationId !== conversationId ||
                message.senderFirebaseUid !== firebaseUser.uid
              ) {
                return message;
              }
              return {
                ...message,
                readAt,
                readBy: Array.from(new Set([...(message.readBy || []), readerUid]))
              };
            })
          );
        });

        socket.on('call:updated', (payload: any) => {
          const call = normalizeCallRecord(payload?.call || payload);
          if (
            ['declined', 'missed', 'ended'].includes(call.status) ||
            (call.status === 'accepted' && Boolean(call.endedAt))
          ) {
            const refreshCallState =
              activeViewRef.current === 'Messages' &&
              activeConversationIdRef.current === call.conversationId
                ? markCallHistoryRead(call.conversationId).then(() => refreshConversations())
                : refreshConversations();
            refreshCallState.catch((error) => {
              console.error('Unable to refresh unread call counts.', error);
            });
          }
          const receivingParticipant = call.participants.find(
            (participant) => participant.firebaseUid === firebaseUser.uid
          );
          if (activeConversationIdRef.current === call.conversationId) {
            setCallHistory((prev) => {
              const idx = prev.findIndex((c) => c.callId === call.callId);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = call;
                return next;
              }
              return [call, ...prev];
            });
          }

          if (
            ['ringing', 'accepted'].includes(call.status) &&
            call.initiatorUid !== firebaseUser.uid &&
            !activeCallRef.current
          ) {
            if (
              receivingParticipant &&
              String(receivingParticipant.status || 'ringing') === 'ringing'
            ) {
              setIncomingCall(call);
              startRingtone();
            } else if (!call.participants.length) {
              setIncomingCall(call);
              startRingtone();
            }
          } else if (call.initiatorUid === firebaseUser.uid) {
            setIncomingCall(null);
          }

          if (
            incomingCallRef.current?.callId === call.callId &&
            (!['ringing', 'accepted'].includes(call.status) ||
              (call.status === 'accepted' && receivingParticipant &&
                receivingParticipant.status !== 'ringing'))
          ) {
            api.get(
              `/messages/conversations/${encodeURIComponent(call.conversationId)}/calls?limit=100`
            ).then((response) => {
              if (incomingCallRef.current?.callId !== call.callId) return;
              const calls: NormalizedCallRecord[] = Array.isArray(response?.data?.calls)
                ? response.data.calls.map(normalizeCallRecord)
                : [];
              const currentCall = calls.find((item) => item.callId === call.callId);
              const currentParticipant = currentCall?.participants.find(
                (participant) => participant.firebaseUid === firebaseUser.uid
              );
              if (
                currentCall &&
                ['ringing', 'accepted'].includes(currentCall.status) &&
                (!currentCall.participants.length || currentParticipant?.status === 'ringing')
              ) {
                setIncomingCall(currentCall);
                startRingtone();
                return;
              }
              stopRingtone();
              setIncomingCall(null);
            }).catch(() => {});
          }

          if (activeCallRef.current?.call.callId === call.callId) {
            if (call.status === 'ended' || call.status === 'missed' || call.status === 'declined') {
              cleanupWebRtc();
              setActiveCall(null);
            } else {
              if (call.status === 'active' || call.status === 'accepted') {
                stopRingtone();
              }
              setActiveCall((prev) =>
                prev
                  ? {
                      ...prev,
                      call,
                      startedAtMs:
                        prev.startedAtMs ||
                        (['active', 'accepted'].includes(call.status) ? Date.now() : null),
                      statusText:
                        call.status === 'active'
                          ? 'Connected'
                          : call.status === 'accepted'
                            ? 'Connecting…'
                            : 'Ringing…',
                      canInvite: call.participants.filter((participant) =>
                        ['ringing', 'accepted'].includes(String(participant.status || 'ringing'))
                      ).length < 4
                    }
                  : null
              );
              syncRemotePeersState();
            }
          }
        });

        socket.on('call:participant-updated', (payload: any) => {
          const callId = String(payload?.call_id || payload?.callId || '');
          const callStatus = String(payload?.call_status || payload?.callStatus || '');
          if (callId !== activeCallRef.current?.call.callId) return;

          const rawParticipants = Array.isArray(payload?.participants) ? payload.participants : null;
          if (rawParticipants) {
            const currentParticipants = activeCallRef.current?.call.participants || [];
            const nextParticipants = normalizeCallRecord({
              callId,
              participants: rawParticipants
            }).participants;
            const acceptedUids = new Set(
              nextParticipants
                .filter((participant) => participant.status === 'accepted')
                .map((participant) => participant.firebaseUid)
            );
            currentParticipants
              .filter((participant) =>
                participant.status === 'accepted' &&
                participant.firebaseUid !== firebaseUser.uid &&
                !acceptedUids.has(participant.firebaseUid)
              )
              .forEach((participant) => {
                peerConnectionsRef.current.get(participant.firebaseUid)?.close();
                peerConnectionsRef.current.delete(participant.firebaseUid);
                remoteStreamsRef.current.delete(participant.firebaseUid);
                pendingIceCandidatesRef.current.delete(participant.firebaseUid);
                iceRestartingRef.current.delete(participant.firebaseUid);
                setRemotePeers((previous) =>
                  previous.filter((peer) => peer.firebaseUid !== participant.firebaseUid)
                );
              });
          }
          setActiveCall((prev) => {
            if (!prev || prev.call.callId !== callId) return prev;
            const participants = rawParticipants
              ? normalizeCallRecord({ ...prev.call, participants: rawParticipants }).participants
              : prev.call.participants;
            const isAccepted = callStatus === 'accepted';
            const activeParticipantCount = participants.filter((participant) =>
              ['ringing', 'accepted'].includes(String(participant.status || 'ringing'))
            ).length;
            return {
              ...prev,
              call: { ...prev.call, status: isAccepted ? 'accepted' : prev.call.status, participants },
              startedAtMs: isAccepted ? prev.startedAtMs || Date.now() : prev.startedAtMs,
              statusText: isAccepted ? 'Connecting…' : prev.statusText,
              canInvite: activeParticipantCount < 4
            };
          });
          if (callStatus === 'accepted') stopRingtone();
        });

        socket.on('call:join', (payload: any) => {
          const callId = String(payload?.callId || '');
          const joinerUid = String(payload?.firebaseUid || payload?.firebase_uid || '');
          const currentCall = activeCallRef.current?.call;
          if (currentCall?.callId === callId && joinerUid && joinerUid !== firebaseUser.uid) {
            const isGroupCall = String(currentCall.conversationType || '').toLowerCase() === 'group';
            const shouldOffer = isGroupCall
              ? firebaseUser.uid.localeCompare(joinerUid) < 0
              : currentCall.initiatorUid === firebaseUser.uid;
            createPeerConnection(joinerUid, shouldOffer).catch((error) => {
              console.error('Unable to connect to call participant:', error);
              setCallError('Unable to establish the call connection. Please try again.');
            });
          }
        });

        socket.on('call:leave', (payload: any) => {
          const callId = String(payload?.callId || '');
          const leaverUid = String(payload?.firebaseUid || payload?.firebase_uid || '');
          if (activeCallRef.current?.call.callId === callId && leaverUid) {
            const pc = peerConnectionsRef.current.get(leaverUid);
            if (pc) {
              pc.close();
              peerConnectionsRef.current.delete(leaverUid);
            }
            remoteStreamsRef.current.delete(leaverUid);
            syncRemotePeersState();
          }
        });

        socket.on('call:signal', async (payload: any) => {
          const fromUid = String(
            payload?.fromFirebaseUid || payload?.from_uid || payload?.from || ''
          );
          const callId = String(payload?.callId || payload?.call_id || '');
          const signal = payload?.signal;
          if (!fromUid || !signal || activeCallRef.current?.call.callId !== callId) return;

          try {
            const pc = await createPeerConnection(fromUid, false);
            if (signal.type === 'offer' && signal.sdp) {
              await pc.setRemoteDescription(
                new RTCSessionDescription({ type: 'offer', sdp: signal.sdp })
              );
              const queued = pendingIceCandidatesRef.current.get(fromUid) || [];
              for (const cand of queued) {
                await pc.addIceCandidate(new RTCIceCandidate(cand));
              }
              pendingIceCandidatesRef.current.delete(fromUid);
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              const call = activeCallRef.current?.call;
              const localDescription = pc.localDescription;
              if (!call?.conversationId || !localDescription?.sdp) {
                throw new Error('The WebRTC answer is incomplete.');
              }
              await emitCallSignal({
                conversationId: call.conversationId || payload?.conversation_id,
                callId,
                targetUid: fromUid,
                signal: { type: 'answer', sdp: localDescription.sdp }
              });
            } else if (signal.type === 'answer' && signal.sdp) {
              await pc.setRemoteDescription(
                new RTCSessionDescription({ type: 'answer', sdp: signal.sdp })
              );
              const queued = pendingIceCandidatesRef.current.get(fromUid) || [];
              for (const cand of queued) {
                await pc.addIceCandidate(new RTCIceCandidate(cand));
              }
              pendingIceCandidatesRef.current.delete(fromUid);
            } else if (signal.type === 'candidate' && signal.candidate) {
              if (pc.remoteDescription) {
                await pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
              } else {
                const list = pendingIceCandidatesRef.current.get(fromUid) || [];
                list.push(signal.candidate);
                pendingIceCandidatesRef.current.set(fromUid, list);
              }
            }
          } catch (err) {
            console.error('WebRTC signal error:', err);
          }
        });

        socket.connect();
      } catch (err) {
        console.error('Messages socket setup error:', err);
      }
    })();

    return () => {
      cancelled = true;
      if (presenceTimer) window.clearInterval(presenceTimer);
      window.removeEventListener('pagehide', handlePageHide);
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      cleanupWebRtc();
    };
  }, [
    authReady,
    cleanupWebRtc,
    createPeerConnection,
    emitCallSignal,
    connectCallPeers,
    firebaseUser,
    joinCallRoomSocket,
    markCallHistoryRead,
    markConversationRead,
    refreshConversations,
    selectConversation,
    startRingtone,
    stopRingtone,
    syncRemotePeersState
  ]);

  // Handle pending message context navigation
  useEffect(() => {
    if (activeView !== 'Messages' || !pendingMessageContext || !authReady || !firebaseUser) return;
    let active = true;
    (async () => {
      if (pendingMessageContext.conversationId) {
        selectConversation(pendingMessageContext.conversationId);
        clearPendingMessageContext();
        return;
      }
      if (pendingMessageContext.targetUid) {
        const existingDm = conversationsRef.current.find(
          (c) =>
            (c.type === 'direct' || c.type === 'dm') &&
            c.participants?.some((p) => p.firebaseUid === pendingMessageContext.targetUid)
        );
        if (existingDm) {
          selectConversation(existingDm.id);
        } else if (active) {
          await createConversation({
            type: 'direct',
            projectId: pendingMessageContext.projectId || null,
            memberFirebaseUids: [pendingMessageContext.targetUid]
          });
        }
        clearPendingMessageContext();
      }
    })();
    return () => {
      active = false;
    };
  }, [
    activeView,
    authReady,
    clearPendingMessageContext,
    createConversation,
    firebaseUser,
    pendingMessageContext,
    selectConversation
  ]);

  // Mark active conversation read when switching into Messages view
  useEffect(() => {
    if (activeView === 'Messages' && activeConversationId) {
      markConversationRead(activeConversationId);
    }
  }, [activeView, activeConversationId, markConversationRead]);

  const value: MessagesCallContextValue = {
    conversations,
    teammates,
    activeConversationId,
    activeConversation,
    messages,
    callHistory,
    hasOlderMessages,
    loadingConversations,
    loadingMessages,
    loadingOlderMessages,
    messagesError,
    presenceMap,
    selectConversation,
    refreshConversations,
    loadOlderMessages,
    sendMessage,
    editMessage,
    toggleReaction,
    togglePinMessage,
    toggleDecisionMessage,
    deleteMessage,
    forwardMessage,
    createConversation,
    clearConversation,
    deleteConversation,
    deleteChannel,
    addConversationMembers,
    joinConversation,
    catchUpConversation,
    restorePendingCatchUpSummary,
    shareCatchUpSummary,
    linkTaskToMessage,
    activeCall,
    incomingCall,
    startingCall,
    callError,
    dismissCallError: () => setCallError(''),
    localStream,
    remotePeers,
    startCall,
    acceptIncomingCall,
    declineIncomingCall,
    hangUpCall,
    toggleMute,
    toggleCamera,
    inviteToCall,
    joinOngoingCall
  };

  return <MessagesCallContext.Provider value={value}>{children}</MessagesCallContext.Provider>;
};

export function useMessagesCall(): MessagesCallContextValue {
  const ctx = useContext(MessagesCallContext);
  if (!ctx) {
    throw new Error('useMessagesCall must be used within MessagesCallProvider');
  }
  return ctx;
}

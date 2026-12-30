import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { onIdTokenChanged } from 'firebase/auth';
import { io } from 'socket.io-client';
import { api, apiBaseUrl } from '../services/api';
import { requestCallAudioStop } from '../services/callAudioEvents';
import { messageCallsApi } from '../services/messageCalls';
import { firebaseAuth } from '../services/firebase';
import type { ChatAttachment, ChatMessage, Conversation } from '../types/dashboard';
import type { SocketIoClient } from '../vite-env';
import { registerCallSocketEvents } from './callSocketEvents';
import { useCallWorkflow } from './callWorkflow';
import { getAvatarSource, getUserInitials, useDashboard } from './DashboardContext';
import {
  type ActiveCallSession,
  MessagesCallContext,
  type MessagesCallContextValue,
  type NormalizedCallRecord,
  type TeammateRecord,
  normalizeCallRecord,
  normalizeChatMessage,
  normalizeConversation
} from './messagesCallShared';

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function isCallStatusConnected(status: string): boolean {
  return status === 'accepted' || status === 'active';
}

function isCallWithinRingExpiry(call: NormalizedCallRecord | null | undefined): boolean {
  return Boolean(call && ['ringing', 'accepted'].includes(call.status));
}

function isIncomingCallRinging(
  call: NormalizedCallRecord | null | undefined,
  firebaseUid: string
): boolean {
  return isCallWithinRingExpiry(call) &&
    Boolean(call?.participants.some(
      (participant) => participant.firebaseUid === firebaseUid && participant.status === 'ringing'
    ));
}

type UnknownRecord = Record<string, unknown>;

function toRecord(value: unknown): UnknownRecord {
  return value && typeof value === 'object' ? (value as UnknownRecord) : {};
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
    showDashboardToast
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
  const [activeCall, setActiveCallState] = useState<ActiveCallSession | null>(null);
  const [incomingCall, setIncomingCallState] = useState<NormalizedCallRecord | null>(null);
  const [isPageVisible, setIsPageVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  const [startingCall, setStartingCallState] =
    useState<MessagesCallContextValue['startingCall']>(null);
  const [callError, setCallError] = useState('');

  const socketRef = useRef<SocketIoClient | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const activeViewRef = useRef(activeView);
  const conversationsRef = useRef<Conversation[]>([]);
  const teammatesRef = useRef<TeammateRecord[]>([]);
  const activeCallRef = useRef<ActiveCallSession | null>(null);
  const incomingCallRef = useRef<NormalizedCallRecord | null>(null);
  const startingCallRef = useRef<MessagesCallContextValue['startingCall']>(null);
  const reactionVersionRef = useRef(new Map<string, number>());
  const pageVisibleRef = useRef(
    typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  const callStateVersionsRef = useRef(new Map<string, number>());
  const callReconciliationRef = useRef<Promise<void> | null>(null);
  const latestIdTokenRef = useRef('');
  const seenUnreadMessageIdsRef = useRef<Set<string>>(new Set());
  const startCallSeqRef = useRef(0);
  const startCallCancelledRef = useRef(false);
  const acceptingCallRef = useRef(false);
  const acceptedCallIdsRef = useRef<Set<string>>(new Set());
  const joiningCallRef = useRef(false);

  const currentUid = firebaseUser?.uid || currentUser?.uid || '';
  const cleanupCallState = useCallback(() => requestCallAudioStop(), []);

  const setActiveCall = useCallback(
    (next: React.SetStateAction<ActiveCallSession | null>) => {
      const current = activeCallRef.current;
      const resolved = typeof next === 'function'
        ? (next as (previous: ActiveCallSession | null) => ActiveCallSession | null)(current)
        : next;
      activeCallRef.current = resolved;
      setActiveCallState(resolved);
    },
    []
  );

  const setIncomingCall = useCallback(
    (next: React.SetStateAction<NormalizedCallRecord | null>) => {
      const current = incomingCallRef.current;
      const resolved = typeof next === 'function' ? next(current) : next;
      incomingCallRef.current = resolved;
      setIncomingCallState(resolved);
    },
    []
  );

  const setStartingCall = useCallback(
    (next: React.SetStateAction<MessagesCallContextValue['startingCall']>) => {
      const current = startingCallRef.current;
      const resolved = typeof next === 'function' ? next(current) : next;
      startingCallRef.current = resolved;
      setStartingCallState(resolved);
    },
    []
  );

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  const recordCallStateVersion = useCallback((call: NormalizedCallRecord) => {
    if (!call.callId || call.stateVersion === undefined) return;
    const previousVersion = callStateVersionsRef.current.get(call.callId);
    if (previousVersion === undefined || call.stateVersion > previousVersion) {
      callStateVersionsRef.current.set(call.callId, call.stateVersion);
    }
  }, []);

  const isOlderCallState = useCallback((callId: string, stateVersion: unknown) => {
    if (!callId || stateVersion === null || stateVersion === undefined) return false;
    const nextVersion = Number(stateVersion);
    if (!Number.isFinite(nextVersion)) return false;
    const previousVersion = callStateVersionsRef.current.get(callId);
    return previousVersion !== undefined && nextVersion < previousVersion;
  }, []);

  const incomingCallForUi = isIncomingCallRinging(incomingCall, currentUid) ? incomingCall : null;

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  useEffect(() => {
    incomingCallRef.current = incomingCall;
  }, [incomingCall]);

  useEffect(() => {
    if (incomingCall) recordCallStateVersion(incomingCall);
  }, [incomingCall, recordCallStateVersion]);

  useEffect(() => {
    if (activeCall) recordCallStateVersion(activeCall.call);
  }, [activeCall, recordCallStateVersion]);

  useEffect(() => {
    callHistory.forEach(recordCallStateVersion);
  }, [callHistory, recordCallStateVersion]);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConversationId) || null,
    [conversations, activeConversationId]
  );

  const resolvePersonProfileImage = useCallback(
    (uid?: string, existingAvatar?: string, conversationId?: string): string => {
      if (existingAvatar) return existingAvatar;
      const cleanUid = String(uid || '').trim();
      if (!cleanUid) return '';
      if (cleanUid === currentUid) {
        return getAvatarSource(currentUser);
      }
      const matchedConversation = conversationId
        ? conversationsRef.current.find((c) => c.id === conversationId)
        : null;
      const convParticipant = matchedConversation?.participants?.find(
        (p) => p.firebaseUid === cleanUid
      );
      if (convParticipant) {
        const avatar = getAvatarSource(convParticipant);
        if (avatar) return avatar;
      }
      const teammate = teammatesRef.current.find((t) => t.firebaseUid === cleanUid);
      if (teammate?.profileImage) return teammate.profileImage;
      for (const conv of conversationsRef.current) {
        const participant = conv.participants?.find((p) => p.firebaseUid === cleanUid);
        const avatar = participant ? getAvatarSource(participant) : '';
        if (avatar) return avatar;
      }
      return '';
    },
    [currentUid, currentUser]
  );

  // Enrich normalized call with conversation details & participant profile pictures when omitted by backend
  const enrichCallRecord = useCallback(
    (rawInput: unknown): NormalizedCallRecord => {
      const call = normalizeCallRecord(rawInput);
      const matchedConversation = call.conversationId
        ? conversationsRef.current.find((c) => c.id === call.conversationId)
        : undefined;
      if (!call.projectId && matchedConversation?.projectId) {
        call.projectId = matchedConversation.projectId;
      }
      if (!call.conversationType) {
        if (matchedConversation?.type) {
          call.conversationType = String(matchedConversation.type).toLowerCase();
        } else if (call.participants.length > 2) {
          call.conversationType = 'group';
        }
      }
      if (!call.conversationName && call.conversationId) {
        if (matchedConversation?.name || matchedConversation?.title) {
          call.conversationName = String(
            matchedConversation.name || matchedConversation.title || ''
          );
        }
      }

      if (call.participants.length) {
        call.participants = call.participants.map((participant) => ({
          ...participant,
          profileImage: resolvePersonProfileImage(
            participant.firebaseUid,
            participant.profileImage,
            call.conversationId
          )
        }));
      }

      call.initiatorAvatar = resolvePersonProfileImage(
        call.initiatorUid,
        call.initiatorAvatar,
        call.conversationId
      );

      const fallbackCalleeUid =
        call.calleeUid ||
        call.participants.find((p) => p.firebaseUid && p.firebaseUid !== call.initiatorUid)
          ?.firebaseUid ||
        matchedConversation?.participants?.find(
          (p) => p.firebaseUid && p.firebaseUid !== call.initiatorUid
        )?.firebaseUid ||
        '';
      if (fallbackCalleeUid) {
        call.calleeUid = fallbackCalleeUid;
      }
      call.calleeAvatar = resolvePersonProfileImage(
        fallbackCalleeUid,
        call.calleeAvatar,
        call.conversationId
      );

      return call;
    },
    [resolvePersonProfileImage]
  );

  // Compute teammates merging project members, accessibleMembers, and conversation participants + live presence
  const teammates = useMemo<TeammateRecord[]>(() => {
    const map = new Map<string, TeammateRecord>();
    const addPerson = (rawInput: unknown) => {
      const raw = toRecord(rawInput);
      const uid = String(raw.firebaseUid || raw.firebase_uid || raw.uid || '').trim();
      if (!uid || uid === currentUid) return;
      const existing = map.get(uid);
      const presence = presenceMap[uid];
      const name = String(
        raw.name || raw.displayName || existing?.name || raw.email || 'Teammate'
      );
      const isOnline =
        presence !== undefined
          ? presence.isOnline
          : Boolean(raw.isOnline ?? raw.is_online ?? existing?.isOnline);
      const lastSeenAt =
        presence?.lastSeenAt ??
        (typeof raw.lastSeenAt === 'string'
          ? raw.lastSeenAt
          : typeof raw.last_seen_at === 'string'
            ? raw.last_seen_at
            : existing?.lastSeenAt ?? null);
      map.set(uid, {
        firebaseUid: uid,
        name,
        email: String(raw.email || existing?.email || ''),
        role: String(raw.role || existing?.role || 'Member'),
        profileImage: getAvatarSource(raw) || existing?.profileImage || '',
        initials: String(raw.initials || existing?.initials || getUserInitials(name)),
        tone: String(raw.tone || existing?.tone || 'teal'),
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

  useEffect(() => {
    teammatesRef.current = teammates;
  }, [teammates]);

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
      await messageCallsApi.markHistoryRead(conversationId);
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
        const shouldLoadCallHistory = ['direct', 'dm', 'group'].includes(
          String(conversationType || '').toLowerCase()
        );
        const [msgRes, callRes] = await Promise.all([
          api.get(`/messages/conversations/${encodeURIComponent(conversationId)}/messages?limit=100`),
          shouldLoadCallHistory
            ? messageCallsApi
              .getHistory(conversationId)
                .catch(() => null)
            : Promise.resolve(null)
        ]);
        const rawMsgs = msgRes?.data?.messages || [];
        const dedupedMsgs = new Map<string, ChatMessage>();
        if (Array.isArray(rawMsgs)) {
          rawMsgs.map(normalizeChatMessage).forEach((m) => {
            if (m.id) dedupedMsgs.set(m.id, m);
          });
        }
        const normalizedMsgs = [...dedupedMsgs.values()].sort(
          (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
        );
        if (activeConversationIdRef.current !== conversationId) return;
        setMessages(normalizedMsgs);
        const nextCursor =
          typeof msgRes?.data?.nextCursor === 'string' ? msgRes.data.nextCursor : null;
        setOlderMessagesCursor(nextCursor);
        setHasOlderMessages(
          Boolean(msgRes?.data?.hasMore || msgRes?.data?.has_more) && Boolean(nextCursor)
        );

        const rawCalls = callRes?.data?.calls || [];
        const dedupedCalls = new Map<string, NormalizedCallRecord>();
        if (Array.isArray(rawCalls)) {
          rawCalls.map(enrichCallRecord).forEach((c) => {
            if (c.callId) {
              dedupedCalls.set(c.callId, c);
              recordCallStateVersion(c);
            }
          });
        }
        setCallHistory([...dedupedCalls.values()]);
        if (shouldLoadCallHistory && callRes) {
          await markCallHistoryRead(conversationId);
        }
        void markConversationRead(conversationId);
      } catch (err: unknown) {
        if (activeConversationIdRef.current === conversationId) {
          setMessagesError(getErrorMessage(err, 'Unable to load conversation messages.'));
        }
      } finally {
        if (activeConversationIdRef.current === conversationId) {
          setLoadingMessages(false);
        }
      }
    },
    [enrichCallRecord, markCallHistoryRead, markConversationRead, recordCallStateVersion]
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
      void fetchConversationThread(conversationId);
    },
    [fetchConversationThread]
  );

  const refreshConversations = useCallback(
    async ({
      selectLatest = false,
      silent = false
    }: { selectLatest?: boolean; silent?: boolean } = {}): Promise<Conversation[]> => {
      if (!silent) {
        setLoadingConversations(true);
        setMessagesError('');
      }
      try {
        const res = await api.get('/messages/conversations');
        const listRaw = Array.isArray(res?.data?.conversations)
          ? res.data.conversations.map(normalizeConversation)
          : [];
        const dedupedList = [...new Map<string, Conversation>(
          listRaw.filter((c: Conversation) => Boolean(c.id)).map((c: Conversation) => [c.id, c])
        ).values()];
        conversationsRef.current = dedupedList;
        setConversations(dedupedList);

        // Seed initial presence map
        setPresenceMap((prev) => {
          const next = { ...prev };
          dedupedList.forEach((conv) => {
            (conv.participants || []).forEach((p) => {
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

        if (selectLatest && dedupedList.length && !activeConversationIdRef.current) {
          selectConversation(dedupedList[0].id);
        } else if (
          activeConversationIdRef.current &&
          !dedupedList.some((c) => c.id === activeConversationIdRef.current)
        ) {
          selectConversation(dedupedList[0]?.id || null);
        }
        return dedupedList;
      } catch (err: unknown) {
        if (!silent) {
          setMessagesError(getErrorMessage(err, 'Unable to load conversations.'));
        }
        return [];
      } finally {
        if (!silent) {
          setLoadingConversations(false);
        }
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
    ) {
      return;
    }
    setLoadingOlderMessages(true);
    try {
      const res = await api.get(
        `/messages/conversations/${encodeURIComponent(convId)}/messages?limit=100&before=${encodeURIComponent(olderMessagesCursor)}`
      );
      if (activeConversationIdRef.current !== convId) return;
      const older: ChatMessage[] = Array.isArray(res?.data?.messages)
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
          const merged = [...older.filter((m) => m.id && !existingIds.has(m.id)), ...prev];
          return merged.sort(
            (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
          );
        });
      }
    } catch (err: unknown) {
      showDashboardToast(getErrorMessage(err, 'Unable to load earlier messages.'), 'error');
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
      } catch (err: unknown) {
        setMessages((prev) =>
          prev.map((m) =>
            m.clientMessageId === clientMessageId ? { ...m, optimistic: false, failed: true } : m
          )
        );
        showDashboardToast(getErrorMessage(err, 'Unable to send message.'), 'error');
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
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to edit message.'), 'error');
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
        setMessages((previousMessages) =>
          previousMessages.map((message) => {
            if (message.id !== messageId) return message;
            const reactions = { ...(message.reactions || {}) };
            if (nextUsers.length) reactions[emoji] = nextUsers;
            else delete reactions[emoji];
            return { ...message, reactions };
          })
        );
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
      } catch (err: unknown) {
        if (reactionVersionRef.current.get(versionKey) === version) {
          reactionVersionRef.current.delete(versionKey);
          setMessages((previousMessages) =>
            previousMessages.map((message) => {
              if (message.id !== messageId) return message;
              const reactions = { ...(message.reactions || {}) };
              if (previousUsers.length) reactions[emoji] = previousUsers;
              else delete reactions[emoji];
              return { ...message, reactions };
            })
          );
        }
        showDashboardToast(getErrorMessage(err, 'Unable to update reaction.'), 'error');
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
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to pin message.'), 'error');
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
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to update decision marker.'), 'error');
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
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to delete message.'), 'error');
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
          void fetchConversationThread(targetConversationId);
        }
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to forward message.'), 'error');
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
        const requestedProjectId =
          typeof payload.projectId === 'string' ? payload.projectId.trim() : '';
        const directRecipientUid = payload.memberFirebaseUids[0];
        const sharedProject =
          type === 'direct' && !requestedProjectId && directRecipientUid
            ? projects.find((project) => {
                const projectMemberUids = new Set(
                  [
                    project.creatorFirebaseUid,
                    ...(project.acceptedMembers || []).map(
                      (member) => member.firebaseUid || member.firebase_uid || member.uid
                    )
                  ].filter((uid): uid is string => Boolean(uid))
                );
                return projectMemberUids.has(currentUid) && projectMemberUids.has(directRecipientUid);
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

          void api
            .get('/messages/conversations')
            .then((conversationsRes) => {
              const refreshedConversations: Conversation[] = Array.isArray(
                conversationsRes?.data?.conversations
              )
                ? conversationsRes.data.conversations.map(normalizeConversation)
                : [];
              const refreshedConversation = refreshedConversations.find(
                (conversation) => conversation.id === conv.id
              );
              if (!refreshedConversation) return;

              setConversations((previous) =>
                previous.map((conversation) =>
                  conversation.id === refreshedConversation.id
                    ? refreshedConversation
                    : conversation
                )
              );
            })
            .catch(() => {
              // Keep the created conversation if background hydration fails.
            });
        }
        return conv;
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to create conversation.'), 'error');
        return null;
      }
    },
    [currentUid, projects, selectConversation, showDashboardToast]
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
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to clear chat.'), 'error');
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
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to delete conversation.'), 'error');
      }
    },
    [selectConversation, showDashboardToast]
  );

  const deleteChannel = useCallback(
    async (conversationId: string) => {
      try {
        await api.delete(`/messages/conversations/${encodeURIComponent(conversationId)}/channel`);
        const remaining = conversationsRef.current.filter(
          (conversation) => conversation.id !== conversationId
        );
        setConversations(remaining);
        if (activeConversationIdRef.current === conversationId) {
          selectConversation(remaining[0]?.id || null);
        }
        showDashboardToast('Channel deleted.', 'success');
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to delete channel.'), 'error');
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
          setConversations((previous) =>
            previous.map((conversation) =>
              conversation.id === conversationId ? updated : conversation
            )
          );
        }
        showDashboardToast('Members added to channel.', 'success');
        return true;
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to add channel members.'), 'error');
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
            ? previous.map((conversation) =>
                conversation.id === conversationId ? joinedConversation : conversation
              )
            : [joinedConversation, ...previous];
        });
        selectConversation(conversationId);
        showDashboardToast('Joined conversation.', 'success');
        return true;
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to join conversation.'), 'error');
        return false;
      }
    },
    [selectConversation, showDashboardToast]
  );

  const catchUpConversation = useCallback(
    async (conversationId: string) => {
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
      } catch (error: unknown) {
        showDashboardToast(
          getErrorMessage(error, 'Unable to catch up on this conversation.'),
          'error'
        );
        return null;
      }
    },
    [showDashboardToast]
  );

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

  const shareCatchUpSummary = useCallback(
    async (conversationId: string, summaryId: string) => {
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
        setConversations((previous) =>
          previous.map((conversation) =>
            conversation.id === conversationId
              ? {
                  ...conversation,
                  lastMessageText: botMessage.body,
                  lastMessageAt: botMessage.createdAt
                }
              : conversation
          )
        );
        showDashboardToast('Catch Me Up summary shared to the conversation.', 'success');
        return true;
      } catch (error: unknown) {
        showDashboardToast(
          getErrorMessage(error, 'Unable to share the Catch Me Up summary.'),
          'error'
        );
        return false;
      }
    },
    [showDashboardToast]
  );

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

  const {
    joinCallRoomSocket,
    startCall,
    acceptIncomingCall,
    declineIncomingCall,
    joinOngoingCall,
    hangUpCall,
    inviteToCall
  } = useCallWorkflow({
    currentUid,
    activeConversation,
    conversationsRef,
    activeConversationIdRef,
    activeCallRef,
    incomingCallRef,
    startingCallRef,
    startCallSeqRef,
    startCallCancelledRef,
    acceptingCallRef,
    acceptedCallIdsRef,
    joiningCallRef,
    socketRef,
    setStartingCall,
    setCallError,
    setActiveCall,
    setIncomingCall,
    cleanupCallState,
    refreshConversations,
    selectConversation,
    fetchConversationThread,
    enrichCallRecord,
    recordCallStateVersion,
    resolvePersonProfileImage,
    showDashboardToast
  });

  // Reconcile ringing state from PostgreSQL; local device clocks never decide that a call was missed.
  const activeCallId = activeCall?.call.callId || null;
  const activeCallCallStatus = activeCall?.call.status;
  const activeRingingParticipantIds = activeCall?.call.participants
    .filter((participant) => participant.status === 'ringing')
    .map((participant) => participant.firebaseUid)
    .sort()
    .join(',');
  const incomingRingingParticipantStatus = incomingCall?.participants.find(
    (participant) => participant.firebaseUid === currentUid
  )?.status;

  useEffect(() => {
    if (!isPageVisible) return;
    const latestIncomingCall = incomingCallRef.current;
    const latestActiveCall = activeCallRef.current;
    const activeOtherParticipants = latestActiveCall?.call.participants.filter(
      (participant) => participant.firebaseUid !== currentUid
    ) || [];
    const activeHasRingingParticipant = activeOtherParticipants.length > 0
      ? activeOtherParticipants.some((participant) => participant.status === 'ringing')
      : latestActiveCall?.call.status === 'ringing';
    const activeOutgoingCall = latestActiveCall?.isOutgoing &&
      latestActiveCall.call.status === 'ringing' &&
      activeHasRingingParticipant
      ? latestActiveCall.call
      : null;
    const eligibleIncomingCall = isIncomingCallRinging(latestIncomingCall, currentUid)
      ? latestIncomingCall
      : null;
    const ringingCall = eligibleIncomingCall || activeOutgoingCall;
    if (!ringingCall?.callId) return;

    const callId = ringingCall.callId;
    const conversationId = ringingCall.conversationId;
    const isIncoming = Boolean(eligibleIncomingCall);

    let cancelled = false;
    let timer: number | null = null;
    const reconcileCall = async () => {
      if (cancelled) return;
      try {
        const response = await messageCallsApi.getHistory(conversationId);
        if (cancelled) return;
        const calls: NormalizedCallRecord[] = Array.isArray(response?.data?.calls)
          ? response.data.calls.map(enrichCallRecord)
          : [];
        const serverCall = calls.find((call) => call.callId === callId);
        if (!serverCall) {
          timer = window.setTimeout(() => void reconcileCall(), 4000);
          return;
        }

        if (isOlderCallState(serverCall.callId, serverCall.stateVersion)) {
          timer = window.setTimeout(() => void reconcileCall(), 4000);
          return;
        }
        recordCallStateVersion(serverCall);
        if (activeConversationIdRef.current === conversationId) {
          setCallHistory((previous) => {
            const existing = previous.findIndex((call) => call.callId === callId);
            if (existing < 0) return [serverCall, ...previous];
            const next = [...previous];
            next[existing] = serverCall;
            return next;
          });
        }

        const self = serverCall.participants.find((participant) => participant.firebaseUid === currentUid);
        const otherParticipants = serverCall.participants.filter((participant) => participant.firebaseUid !== currentUid);
        const otherAcceptedCount = otherParticipants.filter((participant) => participant.status === 'accepted').length;
        const otherRingingCount = otherParticipants.filter((participant) => participant.status === 'ringing').length;
        const onlySelfLeft = isCallStatusConnected(serverCall.status) &&
          otherParticipants.length > 0 &&
          otherAcceptedCount === 0 &&
          otherRingingCount === 0;
        const terminalStatus = ['ended', 'missed', 'declined'].includes(serverCall.status) ||
          ['left', 'missed', 'declined', 'ended'].includes(String(self?.status || '')) ||
          onlySelfLeft;
        if (terminalStatus) {
          cleanupCallState();
          setCallError('');
          if (incomingCallRef.current?.callId === callId) {
            incomingCallRef.current = null;
            setIncomingCall(null);
          }
          if (activeCallRef.current?.call.callId === callId) setActiveCall(null);
          void refreshConversations({ silent: true }).catch(() => {});
          if (activeConversationIdRef.current === conversationId) {
            void fetchConversationThread(conversationId);
          }
          return;
        }

        const activeCount = serverCall.participants.filter((participant) =>
          ['ringing', 'accepted'].includes(String(participant.status || 'ringing'))
        ).length;

        if (isIncoming && self?.status === 'accepted' && ['accepted', 'active'].includes(serverCall.status)) {
          incomingCallRef.current = null;
          setIncomingCall(null);
          setCallError('');
          setActiveCall({
            call: serverCall,
            isOutgoing: false,
            startedAtMs: serverCall.answeredAt ? Date.parse(serverCall.answeredAt) : Date.now(),
            elapsedSeconds: 0,
            statusText: serverCall.status === 'active' ? 'Connected' : 'Connecting…',
            canInvite: activeCount < 4
          });
          void joinCallRoomSocket(serverCall.callId).catch((error) => {
            console.error('Unable to join call room after cross-device accept:', error);
          });
          return;
        }

        if (
          isIncoming &&
          incomingCallRef.current?.callId === callId &&
          !acceptingCallRef.current &&
          !acceptedCallIdsRef.current.has(callId)
        ) {
          incomingCallRef.current = serverCall;
          setIncomingCall(serverCall);
        } else if (activeCallRef.current?.call.callId === callId) {
          const isConnected = isCallStatusConnected(serverCall.status);
          setActiveCall((previous) => previous?.call.callId === callId
            ? {
                ...previous,
                call: {
                  ...previous.call,
                  ...serverCall,
                  projectId: serverCall.projectId || previous.call.projectId || null,
                  conversationName: serverCall.conversationName || previous.call.conversationName,
                  conversationType: serverCall.conversationType || previous.call.conversationType,
                  initiatorAvatar: serverCall.initiatorAvatar || previous.call.initiatorAvatar,
                  calleeAvatar: serverCall.calleeAvatar || previous.call.calleeAvatar,
                  participants: serverCall.participants.length
                    ? serverCall.participants
                    : previous.call.participants
                },
                startedAtMs: previous.startedAtMs || (
                  isConnected
                    ? (serverCall.answeredAt ? Date.parse(serverCall.answeredAt) : Date.now())
                    : null
                ),
                statusText: serverCall.status === 'active'
                  ? 'Connected'
                  : isConnected
                    ? (previous.statusText === 'Connected' ? 'Connected' : 'Connecting…')
                    : 'Ringing…',
                canInvite: activeCount < 4
              }
            : previous);
        }

        timer = window.setTimeout(() => void reconcileCall(), 4000);
      } catch (error) {
        if (!cancelled) {
          console.warn('[call-state] REST reconciliation failed; preserving ringing state', {
            callId,
            message: error instanceof Error ? error.message : String(error)
          });
          timer = window.setTimeout(() => void reconcileCall(), 4000);
        }
      }
    };
    timer = window.setTimeout(() => void reconcileCall(), 4000);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    activeCallId,
    activeCallCallStatus,
    activeRingingParticipantIds,
    cleanupCallState,
    currentUid,
    enrichCallRecord,
    fetchConversationThread,
    isOlderCallState,
    joinCallRoomSocket,
    recordCallStateVersion,
    refreshConversations,
    incomingCall?.status,
    incomingCall?.ringExpiresAt,
    incomingRingingParticipantStatus,
    isPageVisible,
    setActiveCall,
    setIncomingCall
  ]);

  // Elapsed timer for active call
  const activeCallStatus = activeCall?.call.status;
  const activeCallStartedAtMs = activeCall?.startedAtMs;
  const hasActiveCall = Boolean(activeCall);

  useEffect(() => {
    if (!hasActiveCall || !isCallStatusConnected(activeCallStatus || '') || !activeCallStartedAtMs) {
      return;
    }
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
  }, [hasActiveCall, activeCallStatus, activeCallStartedAtMs, setActiveCall]);

  const reconcileActiveCalls = useCallback((): Promise<void> => {
    if (!currentUid || !pageVisibleRef.current) return Promise.resolve();
    if (callReconciliationRef.current) return callReconciliationRef.current;

    const activeIdAtRequest = activeCallRef.current?.call.callId || null;
    const incomingIdAtRequest = incomingCallRef.current?.callId || null;
    const startSequenceAtRequest = startCallSeqRef.current;
    const versionsAtRequest = new Map(callStateVersionsRef.current);
    const recentConversationId = activeConversationIdRef.current;
    const reconciliation = Promise.all([
      messageCallsApi.getActive(),
      recentConversationId
        ? messageCallsApi.getHistory(recentConversationId).catch(() => null)
        : Promise.resolve(null)
    ])
      .then(([response, recentResponse]) => {
        if (!pageVisibleRef.current) return;
        const recentCallsById = new Map<string, NormalizedCallRecord>();
        if (recentResponse && activeConversationIdRef.current === recentConversationId) {
          const recentCalls: NormalizedCallRecord[] = Array.isArray(recentResponse?.data?.calls)
            ? recentResponse.data.calls.map(enrichCallRecord)
            : [];
          for (const call of recentCalls) {
            if (call.callId && !isOlderCallState(call.callId, call.stateVersion)) {
              recordCallStateVersion(call);
              recentCallsById.set(call.callId, call);
            }
          }
          setCallHistory(recentCalls);
        }
        const calls: NormalizedCallRecord[] = Array.isArray(response?.data?.calls)
          ? response.data.calls.map(enrichCallRecord)
          : [];
        const callsById = new Map<string, NormalizedCallRecord>();
        for (const call of calls) {
          if (!call.callId || isOlderCallState(call.callId, call.stateVersion)) continue;
          recordCallStateVersion(call);
          callsById.set(call.callId, call);
        }

        const currentActive = activeCallRef.current;
        if (currentActive) {
          const currentId = currentActive.call.callId;
          const snapshot = callsById.get(currentId);
          if (snapshot) {
            const self = snapshot.participants.find(
              (participant) => participant.firebaseUid === currentUid
            );
            const otherParticipants = snapshot.participants.filter(
              (participant) => participant.firebaseUid !== currentUid
            );
            const otherAcceptedCount = otherParticipants.filter(
              (participant) => participant.status === 'accepted'
            ).length;
            const otherRingingCount = otherParticipants.filter(
              (participant) => participant.status === 'ringing'
            ).length;
            const onlySelfLeft = isCallStatusConnected(snapshot.status) &&
              otherParticipants.length > 0 &&
              otherAcceptedCount === 0 &&
              otherRingingCount === 0;
            const selfTerminal = self &&
              ['left', 'missed', 'declined', 'ended'].includes(String(self.status || ''));
            if (['ended', 'missed', 'declined'].includes(snapshot.status) || selfTerminal || onlySelfLeft) {
              cleanupCallState();
              setCallError('');
              setActiveCall(null);
            } else {
              const isConnected = isCallStatusConnected(snapshot.status);
              const activeCount = snapshot.participants.filter((participant) =>
                ['ringing', 'accepted'].includes(String(participant.status || 'ringing'))
              ).length;
              setActiveCall((previous) => previous?.call.callId === currentId
                ? {
                    ...previous,
                    call: {
                      ...previous.call,
                      ...snapshot,
                      projectId: snapshot.projectId || previous.call.projectId || null,
                      conversationName: snapshot.conversationName || previous.call.conversationName,
                      conversationType: snapshot.conversationType || previous.call.conversationType,
                      initiatorAvatar: snapshot.initiatorAvatar || previous.call.initiatorAvatar,
                      calleeAvatar: snapshot.calleeAvatar || previous.call.calleeAvatar,
                      participants: snapshot.participants.length
                        ? snapshot.participants
                        : previous.call.participants
                    },
                    startedAtMs: previous.startedAtMs || (
                      isConnected
                        ? (snapshot.answeredAt ? Date.parse(snapshot.answeredAt) : Date.now())
                        : null
                    ),
                    statusText: snapshot.status === 'active'
                      ? 'Connected'
                      : isConnected
                        ? (previous.statusText === 'Connected' ? 'Connected' : 'Connecting…')
                        : 'Ringing…',
                    canInvite: activeCount < 4
                  }
                : previous);
            }
          } else if (
            currentId === activeIdAtRequest &&
            startCallSeqRef.current === startSequenceAtRequest &&
            !startingCallRef.current &&
            (callStateVersionsRef.current.get(currentId) ?? 0) <=
              (versionsAtRequest.get(currentId) ?? 0)
          ) {
            const recentMatch = recentCallsById.get(currentId);
            const recentSelf = recentMatch?.participants.find(
              (participant) => participant.firebaseUid === currentUid
            );
            const isConfirmedGone = !recentMatch ||
              ['ended', 'missed', 'declined'].includes(recentMatch.status) ||
              ['left', 'missed', 'declined', 'ended'].includes(String(recentSelf?.status || ''));
            if (isConfirmedGone) {
              cleanupCallState();
              setCallError('');
              setActiveCall(null);
            }
          }
        }

        const currentIncoming = incomingCallRef.current;
        if (currentIncoming) {
          const snapshot = callsById.get(currentIncoming.callId);
          if (acceptedCallIdsRef.current.has(currentIncoming.callId)) {
            incomingCallRef.current = null;
            setIncomingCall(null);
          } else if (snapshot && isIncomingCallRinging(snapshot, currentUid)) {
            incomingCallRef.current = snapshot;
            setIncomingCall(snapshot);
          } else if (
            currentIncoming.callId === incomingIdAtRequest &&
            (callStateVersionsRef.current.get(currentIncoming.callId) ?? 0) <=
              (versionsAtRequest.get(currentIncoming.callId) ?? 0)
          ) {
            incomingCallRef.current = null;
            setIncomingCall(null);
          }
        }

        if (activeCallRef.current || startingCallRef.current || acceptingCallRef.current) return;
        const acceptedSnapshot = calls.find((call) =>
          ['accepted', 'active'].includes(call.status) && call.participants.some(
            (participant) =>
              participant.firebaseUid === currentUid &&
              ['accepted', 'active'].includes(String(participant.status || '').toLowerCase())
          )
        );
        if (acceptedSnapshot) {
          recordCallStateVersion(acceptedSnapshot);
          setCallError('');
          const restoredSession: ActiveCallSession = {
            call: acceptedSnapshot,
            isOutgoing: acceptedSnapshot.initiatorUid === currentUid,
            startedAtMs: acceptedSnapshot.answeredAt
              ? Date.parse(acceptedSnapshot.answeredAt)
              : Date.now(),
            elapsedSeconds: 0,
            statusText: acceptedSnapshot.status === 'active' ? 'Connected' : 'Connecting…',
            canInvite: acceptedSnapshot.participants.filter((participant) =>
              ['ringing', 'accepted'].includes(String(participant.status || 'ringing'))
            ).length < 4
          };
          setActiveCall(restoredSession);
          incomingCallRef.current = null;
          setIncomingCall(null);
          void joinCallRoomSocket(acceptedSnapshot.callId).catch((error) => {
            console.error('Unable to restore active call after reconciliation:', error);
          });
          return;
        }
        const incomingSnapshot = calls.find((call) =>
          call.initiatorUid !== currentUid &&
          !acceptedCallIdsRef.current.has(call.callId) &&
          isIncomingCallRinging(call, currentUid)
        );
        if (incomingSnapshot) {
          recordCallStateVersion(incomingSnapshot);
          incomingCallRef.current = incomingSnapshot;
          setIncomingCall(incomingSnapshot);
        }
      })
      .catch((error) => {
        console.error('Unable to reconcile active calls:', error);
      })
      .finally(() => {
        callReconciliationRef.current = null;
      });

    callReconciliationRef.current = reconciliation;
    return reconciliation;
  }, [
    cleanupCallState,
    currentUid,
    enrichCallRecord,
    isOlderCallState,
    joinCallRoomSocket,
    recordCallStateVersion,
    setActiveCall,
    setIncomingCall
  ]);

  const socketCallbacksRef = useRef({
    cleanupCallState,
    enrichCallRecord,
    fetchConversationThread,
    isOlderCallState,
    joinCallRoomSocket,
    markCallHistoryRead,
    markConversationRead,
    recordCallStateVersion,
    reconcileActiveCalls,
    refreshConversations,
    selectConversation,
    setActiveCall,
    setIncomingCall,
    setMessagesUnreadCount
  });

  useEffect(() => {
    socketCallbacksRef.current = {
      cleanupCallState,
      enrichCallRecord,
      fetchConversationThread,
      isOlderCallState,
      joinCallRoomSocket,
      markCallHistoryRead,
      markConversationRead,
      recordCallStateVersion,
      reconcileActiveCalls,
      refreshConversations,
      selectConversation,
      setActiveCall,
      setIncomingCall,
      setMessagesUnreadCount
    };
  }, [
    cleanupCallState,
    enrichCallRecord,
    fetchConversationThread,
    isOlderCallState,
    joinCallRoomSocket,
    markCallHistoryRead,
    markConversationRead,
    recordCallStateVersion,
    reconcileActiveCalls,
    refreshConversations,
    selectConversation,
    setActiveCall,
    setIncomingCall,
    setMessagesUnreadCount
  ]);

  // Clear call/presence state when signed out so no stale online indicator persists
  useEffect(() => {
    const unsubscribeAuth = onIdTokenChanged(firebaseAuth, (user) => {
      if (user) return;
      latestIdTokenRef.current = '';
      setConversations([]);
      setPresenceMap({});
      setIncomingCall(null);
      setStartingCall(null);
      setActiveCall(null);
      setCallError('');
      callStateVersionsRef.current.clear();
      acceptedCallIdsRef.current.clear();
      cleanupCallState();
    });
    return () => {
      unsubscribeAuth();
    };
  }, [cleanupCallState, setActiveCall, setIncomingCall, setStartingCall]);

  // Initial load + Presence Heartbeat + Socket.IO connection
  const authenticatedUid = firebaseUser?.uid || '';
  useEffect(() => {
    if (!authReady || !authenticatedUid) return;
    let cancelled = false;
    let presenceTimer: number | null = null;
    let conversationsRefreshTimer: number | null = null;
    let tokenRefreshedOnce = false;

    const unsubscribeToken = onIdTokenChanged(firebaseAuth, (user) => {
      if (!user || user.uid !== authenticatedUid) {
        latestIdTokenRef.current = '';
        return;
      }
      void user.getIdToken().then(
        (token) => {
          if (cancelled || firebaseAuth.currentUser?.uid !== authenticatedUid) return;
          latestIdTokenRef.current = token;
          const socket = socketRef.current;
          if (!socket) return;
          socket.auth = { token };
          if (!socket.connected && socket.active === false) socket.connect();
        },
        () => {}
      );
    });

    void Promise.resolve().then(() => {
      if (!cancelled) {
        return socketCallbacksRef.current.refreshConversations({ selectLatest: true });
      }
      return undefined;
    }).catch(() => {});

    const sendPresence = (isOnline: boolean) => {
      const user = firebaseAuth.currentUser;
      if (!user || user.uid !== authenticatedUid) return;
      void user.getIdToken().then(
        (token) => {
          if (cancelled || firebaseAuth.currentUser?.uid !== authenticatedUid) return;
          latestIdTokenRef.current = token;
          const socket = socketRef.current;
          if (socket) socket.auth = { token };
        },
        () => {}
      );
      api.post('/messages/presence', { isOnline }).catch(() => {});
    };

    sendPresence(true);
    presenceTimer = window.setInterval(() => {
      if (!cancelled && document.visibilityState === 'visible') sendPresence(true);
    }, 25000);
    conversationsRefreshTimer = window.setInterval(() => {
      if (!cancelled && document.visibilityState === 'visible') {
        void socketCallbacksRef.current.refreshConversations({ silent: true });
      }
    }, 45000);

    const handleVisibilityChange = () => {
      if (cancelled) return;
      const isVisible = document.visibilityState === 'visible';
      pageVisibleRef.current = isVisible;
      setIsPageVisible(isVisible);
      if (!isVisible) {
        return;
      }
      sendPresence(true);
      void socketCallbacksRef.current.refreshConversations({ silent: true });
      void socketCallbacksRef.current.reconcileActiveCalls();
    };

    const handlePageHide = () => {
      pageVisibleRef.current = false;
      setIsPageVisible(false);
    };

    const handlePageShow = () => {
      if (cancelled) return;
      pageVisibleRef.current = true;
      setIsPageVisible(true);
      sendPresence(true);
      const socket = socketRef.current;
      if (socket && !socket.connected && socket.active === false) socket.connect();
      void socketCallbacksRef.current.refreshConversations({ silent: true });
      void socketCallbacksRef.current.reconcileActiveCalls();
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);

    (async () => {
      try {
        const user = firebaseAuth.currentUser;
        if (!user || user.uid !== authenticatedUid) return;
        const token = await user.getIdToken();
        if (cancelled || firebaseAuth.currentUser?.uid !== authenticatedUid) return;
        latestIdTokenRef.current = token;
        const socket = io(apiBaseUrl, {
          auth: { token },
          autoConnect: false,
          reconnection: true,
          reconnectionAttempts: Infinity,
          transports: ['websocket', 'polling'],
          tryAllTransports: true
        }) as unknown as SocketIoClient;
        socketRef.current = socket;

        const refreshSocketAuth = async (forceRefresh: boolean, reconnectAfterRefresh = false) => {
          const currentUser = firebaseAuth.currentUser;
          if (!currentUser || currentUser.uid !== authenticatedUid) return;
          try {
            const freshToken = await currentUser.getIdToken(forceRefresh);
            if (cancelled || socketRef.current !== socket) return;
            latestIdTokenRef.current = freshToken;
            socket.auth = { token: freshToken };
            if (reconnectAfterRefresh || (!socket.connected && socket.active === false)) {
              socket.connect();
            }
          } catch (error) {
            console.error('[messages-socket] token refresh failed', {
              uid: authenticatedUid,
              message: error instanceof Error ? error.message : String(error)
            });
          }
        };

        socket.on('connect', () => {
          tokenRefreshedOnce = false;
          console.info('[messages-socket] connected', {
            uid: authenticatedUid,
            socketId: socket.id
          });
          sendPresence(true);
          void socketCallbacksRef.current.reconcileActiveCalls();
          const conversationId = activeConversationIdRef.current;
          if (conversationId) socket.emit('conversation:join', conversationId);
          const currentCall = activeCallRef.current;
          if (
            currentCall?.call.participants.some(
              (participant) =>
                participant.firebaseUid === authenticatedUid && participant.status === 'accepted'
            )
          ) {
            socketCallbacksRef.current.joinCallRoomSocket(currentCall.call.callId)
              .catch((error) => {
                console.error('Unable to restore call presence after reconnect:', error);
              });
          }
        });

        socket.on('connect_error', async (rawErr: unknown) => {
          const err = toRecord(rawErr);
          console.warn('[messages-socket] connect_error', {
            uid: authenticatedUid,
            message: String(err.message || 'Unknown connection error'),
            description: err.description
          });
          if (!tokenRefreshedOnce && /auth|token|expired/i.test(String(err.message || ''))) {
            tokenRefreshedOnce = true;
            await refreshSocketAuth(true, true);
          }
        });

        socket.on('disconnect', (reason: unknown) => {
          console.info('[messages-socket] disconnected', {
            uid: authenticatedUid,
            socketId: socket.id,
            reason: String(reason)
          });
          if (reason === 'io server disconnect') void refreshSocketAuth(true);
        });

        socket.io.on('reconnect_attempt', (attempt: unknown) => {
          console.info('[messages-socket] reconnect attempt', {
            uid: authenticatedUid,
            attempt
          });
        });
        socket.io.on('reconnect', (attempt: unknown) => {
          console.info('[messages-socket] reconnected', {
            uid: authenticatedUid,
            attempt
          });
        });
        socket.io.on('reconnect_error', (error: unknown) => {
          console.warn('[messages-socket] reconnect error', {
            uid: authenticatedUid,
            message: error instanceof Error ? error.message : String(error)
          });
        });
        socket.io.on('reconnect_failed', () => {
          console.error('[messages-socket] reconnection attempts exhausted', {
            uid: authenticatedUid
          });
        });

        socket.on('presence:updated', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const uid = String(payload.firebaseUid || payload.firebase_uid || '');
          if (!uid) return;
          const incomingOnline = payload.isOnline ?? payload.is_online;
          const nextOnline = typeof incomingOnline === 'boolean' ? incomingOnline : undefined;
          const nextLastSeen =
            typeof payload.lastSeenAt === 'string'
              ? payload.lastSeenAt
              : typeof payload.last_seen_at === 'string'
                ? payload.last_seen_at
                : undefined;

          setPresenceMap((prev) => ({
            ...prev,
            [uid]: {
              isOnline: nextOnline !== undefined ? nextOnline : Boolean(prev[uid]?.isOnline),
              lastSeenAt: nextLastSeen !== undefined ? nextLastSeen : prev[uid]?.lastSeenAt ?? null
            }
          }));

          setConversations((prev) =>
            prev.map((conv) => {
              if (!conv.participants?.some((p) => p.firebaseUid === uid)) return conv;
              return {
                ...conv,
                participants: conv.participants.map((p) =>
                  p.firebaseUid === uid
                    ? {
                        ...p,
                        isOnline: nextOnline !== undefined ? nextOnline : p.isOnline,
                        lastSeenAt: nextLastSeen !== undefined ? nextLastSeen : p.lastSeenAt
                      }
                    : p
                )
              };
            })
          );
        });

        socket.on('conversation:created', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const raw = payload.conversation || payload;
          if (!raw) return;
          const conv = normalizeConversation(raw);
          if (!conv.id) return;
          setConversations((prev) =>
            prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev]
          );
        });

        socket.on('conversation:updated', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const raw = payload.conversation || payload;
          if (!raw) return;
          const conv = normalizeConversation(raw);
          if (!conv.id) return;
          setConversations((prev) => {
            const exists = prev.some((c) => c.id === conv.id);
            const updated = exists ? prev.map((c) => (c.id === conv.id ? conv : c)) : [conv, ...prev];
            return updated.sort(
              (a, b) =>
                new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime()
            );
          });
        });

        socket.on('conversation:deleted', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const cid = String(payload.conversationId || payload.conversation_id || '');
          if (!cid) return;
          setConversations((prev) => prev.filter((c) => c.id !== cid));
          if (activeConversationIdRef.current === cid) {
            socketCallbacksRef.current.selectConversation(null);
          }
        });

        socket.on('conversation:cleared', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const cid = String(payload.conversationId || payload.conversation_id || '');
          if (cid && activeConversationIdRef.current === cid) {
            setMessages([]);
            setCallHistory([]);
            setHasOlderMessages(false);
            setOlderMessagesCursor(null);
          }
        });

        socket.on('message:unread', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const conversationId = String(payload.conversation_id || payload.conversationId || '');
          const senderUid = String(
            payload.sender_firebase_uid || payload.senderFirebaseUid || ''
          );
          const messageKey = String(payload.client_message_id || payload.message_id || '');
          if (!conversationId || !messageKey || senderUid === authenticatedUid) return;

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
                lastMessageText: String(
                  payload.body || (payload.has_attachments ? 'Attachment' : '')
                ),
                lastMessageAt: String(payload.created_at || new Date().toISOString()),
                unreadCount: (Number(conversation.unreadCount) || 0) + 1
              };
            });
            if (!foundConversation) {
              socketCallbacksRef.current.refreshConversations({ selectLatest: false, silent: true }).catch(() => {});
            }
            return next.sort(
              (a, b) =>
                new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime()
            );
          });
        });

        socket.on('message:created', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const msg = normalizeChatMessage(payload.message || payload);
          const convId = msg.conversationId;
          const viewingThisThread =
            activeViewRef.current === 'Messages' && activeConversationIdRef.current === convId;

          if (activeConversationIdRef.current === convId && msg.id) {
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
            msg.senderFirebaseUid !== authenticatedUid &&
            Boolean(unreadKey) &&
            !seenUnreadMessageIdsRef.current.has(unreadKey);
          if (shouldIncrementUnread) {
            seenUnreadMessageIdsRef.current.add(unreadKey);
            socketCallbacksRef.current.setMessagesUnreadCount((prevCount) => prevCount + 1);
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
                  viewingThisThread || msg.senderFirebaseUid === authenticatedUid
                    ? 0
                    : (Number(c.unreadCount) || 0) + 1
              };
            });
            if (!foundConversation) {
              socketCallbacksRef.current.refreshConversations({ selectLatest: false, silent: true }).catch(() => {});
            }
            return next.sort(
              (a, b) =>
                new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime()
            );
          });

          if (viewingThisThread && msg.senderFirebaseUid !== authenticatedUid) {
            void socketCallbacksRef.current.markConversationRead(convId);
          }
        });

        socket.on('message:updated', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const msg = normalizeChatMessage(payload.message || payload);
          if (activeConversationIdRef.current === msg.conversationId) {
            setMessages((prev) => prev.map((m) => (m.id === msg.id ? msg : m)));
          }
        });

        socket.on('message:read', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const conversationId = String(payload.conversation_id || payload.conversationId || '');
          const readerUid = String(payload.firebase_uid || payload.firebaseUid || '');
          if (!conversationId || !readerUid || readerUid === authenticatedUid) return;
          const readAt = String(payload.read_at || payload.readAt || new Date().toISOString());
          setMessages((prev) =>
            prev.map((message) => {
              if (
                message.conversationId !== conversationId ||
                message.senderFirebaseUid !== authenticatedUid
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

        registerCallSocketEvents({
          socket,
          authenticatedUid,
          callbacksRef: socketCallbacksRef,
          activeCallRef,
          incomingCallRef,
          acceptingCallRef,
          acceptedCallIdsRef,
          startingCallRef,
          activeConversationIdRef,
          activeViewRef,
          setCallError,
          setCallHistory
        });

        socket.connect();
      } catch (err) {
        console.error('Messages socket setup error:', err);
      }
    })();

    return () => {
      cancelled = true;
      unsubscribeToken();
      if (presenceTimer) window.clearInterval(presenceTimer);
      if (conversationsRefreshTimer) window.clearInterval(conversationsRefreshTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      socketCallbacksRef.current.cleanupCallState();
    };
  }, [authReady, authenticatedUid]);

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
    if (activeView !== 'Messages' || !activeConversationId) return;
    const timer = window.setTimeout(() => {
      void markConversationRead(activeConversationId);
    }, 0);
    return () => window.clearTimeout(timer);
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
    incomingCall: incomingCallForUi,
    startingCall,
    callError,
    dismissCallError: () => setCallError(''),
    startCall,
    acceptIncomingCall,
    declineIncomingCall,
    hangUpCall,
    inviteToCall,
    joinOngoingCall
  };

  return <MessagesCallContext.Provider value={value}>{children}</MessagesCallContext.Provider>;
};

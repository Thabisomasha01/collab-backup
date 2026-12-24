import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { onIdTokenChanged } from 'firebase/auth';
import { ApiError, api, apiBaseUrl } from '../services/api';
import { firebaseAuth, markCurrentUserOffline } from '../services/firebase';
import type { ChatAttachment, ChatMessage, Conversation } from '../types/dashboard';
import type { SocketIoClient } from '../vite-env';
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

const CALL_RINGTONE_URL = new URL('../../../images/microsoft_ringtone.mp3', import.meta.url).href;
const RINGTONE_TAB_ID = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
function isInactiveCallError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    ['CALL_NOT_ACTIVE', 'CALL_NOT_FOUND', 'CALL_INVITE_NOT_FOUND'].includes(error.code || '')
  );
}

function isMissingCallParticipantError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'CALL_PARTICIPANT_NOT_FOUND';
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function isMultiPartyCall(call?: NormalizedCallRecord | null): boolean {
  if (!call) return false;
  return (
    String(call.conversationType || '').toLowerCase() === 'group' ||
    (call.participants?.length || 0) > 2
  );
}

function isCallStatusConnected(status: string): boolean {
  return status === 'accepted' || status === 'active';
}

function isCallWithinRingExpiry(call: NormalizedCallRecord | null | undefined): boolean {
  if (!call || call.status !== 'ringing' || !call.ringExpiresAt) return false;
  const expiresAt = Date.parse(call.ringExpiresAt);
  return Number.isFinite(expiresAt) && Date.now() < expiresAt;
}

function hasRingingParticipant(call: NormalizedCallRecord | null | undefined): boolean {
  return isCallWithinRingExpiry(call) &&
    Boolean(call?.participants.some((participant) => participant.status === 'ringing'));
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
  const [activeCall, setActiveCallState] = useState<ActiveCallSession | null>(null);
  const [incomingCall, setIncomingCallState] = useState<NormalizedCallRecord | null>(null);
  const [isPageVisible, setIsPageVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  const [startingCall, setStartingCall] =
    useState<MessagesCallContextValue['startingCall']>(null);
  const [callError, setCallError] = useState('');

  const socketRef = useRef<SocketIoClient | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const activeViewRef = useRef(activeView);
  const conversationsRef = useRef<Conversation[]>([]);
  const teammatesRef = useRef<TeammateRecord[]>([]);
  const activeCallRef = useRef<ActiveCallSession | null>(null);
  const incomingCallRef = useRef<NormalizedCallRecord | null>(null);
  const [activeCallsById, setActiveCallsById] = useState<Record<string, NormalizedCallRecord>>({});
  const activeCallsByIdRef = useRef(activeCallsById);
  const startingCallRef = useRef<MessagesCallContextValue['startingCall']>(null);
  const reactionVersionRef = useRef(new Map<string, number>());
  const ringAudioRef = useRef<HTMLAudioElement | null>(null);
  const ringAudioBlockedRef = useRef(false);
  const ringFallbackTimerRef = useRef<number | null>(null);
  const ringbackTimerRef = useRef<number | null>(null);
  const ringbackFallbackTimeoutRef = useRef<number | null>(null);
  const ringAudioCallIdRef = useRef<string | null>(null);
  const ringbackCallIdRef = useRef<string | null>(null);
  const ringbackOscillatorsRef = useRef<OscillatorNode[]>([]);
  const ringbackHtmlFallbackRef = useRef(false);
  const ringAudioCtxRef = useRef<AudioContext | null>(null);
  const ringUnlockedRef = useRef(false);
  const pageVisibleRef = useRef(
    typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  const callStateVersionsRef = useRef(new Map<string, number>());
  const loggedRingTransitionsRef = useRef(new Map<string, string>());
  const callReconciliationRef = useRef<Promise<void> | null>(null);
  const soundNotifsRef = useRef(collabSettings.soundNotifs);
  const isActivelyRingingRef = useRef(false);
  const latestIdTokenRef = useRef('');
  const seenUnreadMessageIdsRef = useRef<Set<string>>(new Set());
  const startCallSeqRef = useRef(0);
  const startCallCancelledRef = useRef(false);
  const acceptingCallRef = useRef(false);
  const joiningCallRef = useRef(false);

  const currentUid = firebaseUser?.uid || currentUser?.uid || '';

  const updateActiveCallSnapshot = useCallback(
    (callId: string, call: NormalizedCallRecord | null) => {
      const next = { ...activeCallsByIdRef.current };
      if (call) next[callId] = call;
      else delete next[callId];
      activeCallsByIdRef.current = next;
      setActiveCallsById(next);
    },
    []
  );

  const setActiveCall = useCallback(
    (next: React.SetStateAction<ActiveCallSession | null>) => {
      const current = activeCallRef.current;
      const resolved = typeof next === 'function'
        ? (next as (previous: ActiveCallSession | null) => ActiveCallSession | null)(current)
        : next;
      if (
        current?.call.callId &&
        current.call.callId !== resolved?.call.callId &&
        incomingCallRef.current?.callId !== current.call.callId
      ) {
        updateActiveCallSnapshot(current.call.callId, null);
      }
      if (resolved?.call.callId) {
        updateActiveCallSnapshot(resolved.call.callId, resolved.call);
      }
      activeCallRef.current = resolved;
      setActiveCallState(resolved);
    },
    [updateActiveCallSnapshot]
  );

  const setIncomingCall = useCallback(
    (next: React.SetStateAction<NormalizedCallRecord | null>) => {
      const current = incomingCallRef.current;
      const resolved = typeof next === 'function' ? next(current) : next;
      if (
        current?.callId &&
        current.callId !== resolved?.callId &&
        activeCallRef.current?.call.callId !== current.callId
      ) {
        updateActiveCallSnapshot(current.callId, null);
      }
      if (resolved?.callId) {
        updateActiveCallSnapshot(resolved.callId, resolved);
      }
      incomingCallRef.current = resolved;
      setIncomingCallState(resolved);
    },
    [updateActiveCallSnapshot]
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
    if (previousVersion !== undefined && nextVersion < previousVersion) return true;
    callStateVersionsRef.current.set(callId, nextVersion);
    return false;
  }, []);

  const incomingCallForUi = isIncomingCallRinging(incomingCall, currentUid) ? incomingCall : null;

  useEffect(() => {
    soundNotifsRef.current = collabSettings.soundNotifs;
  }, [collabSettings.soundNotifs]);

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

  useEffect(() => {
    startingCallRef.current = startingCall;
  }, [startingCall]);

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

  // Unified original ringtone player for both outgoing (caller) and incoming (callee) ringing
  const stopFallbackRing = useCallback(() => {
    if (ringFallbackTimerRef.current !== null) {
      window.clearInterval(ringFallbackTimerRef.current);
      ringFallbackTimerRef.current = null;
    }
  }, []);

  const startFallbackRing = useCallback(() => {
    if (
      !soundNotifsRef.current ||
      !isActivelyRingingRef.current ||
      !pageVisibleRef.current ||
      !ringAudioCallIdRef.current ||
      incomingCallRef.current?.callId !== ringAudioCallIdRef.current ||
      !isIncomingCallRinging(incomingCallRef.current, currentUid)
    ) return;
    stopFallbackRing();
    const playToneBurst = () => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = ringAudioCtxRef.current || new AudioCtx();
        ringAudioCtxRef.current = ctx;
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const now = ctx.currentTime;
        const oscA = ctx.createOscillator();
        const oscB = ctx.createOscillator();
        const gain = ctx.createGain();
        oscA.type = 'sine';
        oscB.type = 'sine';
        oscA.frequency.setValueAtTime(440, now);
        oscB.frequency.setValueAtTime(480, now);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.08, now + 0.05);
        gain.gain.setValueAtTime(0.08, now + 0.85);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.95);
        oscA.connect(gain);
        oscB.connect(gain);
        gain.connect(ctx.destination);
        oscA.start(now);
        oscB.start(now);
        oscA.stop(now + 1.0);
        oscB.stop(now + 1.0);
      } catch {
        // ignore Web Audio errors
      }
    };
    playToneBurst();
    ringFallbackTimerRef.current = window.setInterval(() => {
      if (
        !isActivelyRingingRef.current ||
        !soundNotifsRef.current ||
        !pageVisibleRef.current ||
        !ringAudioCallIdRef.current ||
        incomingCallRef.current?.callId !== ringAudioCallIdRef.current ||
        !isIncomingCallRinging(incomingCallRef.current, currentUid)
      ) {
        stopFallbackRing();
        return;
      }
      playToneBurst();
    }, 2400);
  }, [currentUid, stopFallbackRing]);

  const ensureRingAudio = useCallback((): HTMLAudioElement => {
    if (ringAudioRef.current) return ringAudioRef.current;
    const audio = new Audio(CALL_RINGTONE_URL);
    audio.loop = true;
    audio.volume = 0.85;
    audio.preload = 'auto';
    audio.addEventListener('error', () => {
      if (isActivelyRingingRef.current && soundNotifsRef.current) {
        startFallbackRing();
      }
    });
    ringAudioRef.current = audio;
    return audio;
  }, [startFallbackRing]);

  const stopRingback = useCallback(() => {
    if (ringbackTimerRef.current !== null) {
      window.clearInterval(ringbackTimerRef.current);
      ringbackTimerRef.current = null;
    }
    if (ringbackFallbackTimeoutRef.current !== null) {
      window.clearTimeout(ringbackFallbackTimeoutRef.current);
      ringbackFallbackTimeoutRef.current = null;
    }
    ringbackCallIdRef.current = null;
    ringbackOscillatorsRef.current.forEach((oscillator) => {
      try {
        oscillator.stop();
        oscillator.disconnect();
      } catch {
        // The oscillator may have already stopped.
      }
    });
    ringbackOscillatorsRef.current = [];
    ringbackHtmlFallbackRef.current = false;
    if (ringAudioRef.current) {
      try {
        ringAudioRef.current.pause();
        ringAudioRef.current.currentTime = 0;
        ringAudioRef.current.loop = false;
      } catch {
        // Ignore audio teardown errors.
      }
    }
  }, []);

  const stopRingtone = useCallback(() => {
    ringAudioCallIdRef.current = null;
    ringAudioBlockedRef.current = false;
    stopRingback();
    stopFallbackRing();
    if (ringAudioRef.current) {
      try {
        ringAudioRef.current.pause();
        ringAudioRef.current.currentTime = 0;
      } catch {
        // ignore audio teardown error
      }
    }
  }, [stopFallbackRing, stopRingback]);

  const startRingtone = useCallback(
    (call: NormalizedCallRecord, options?: { restart?: boolean }) => {
      if (
        !call.callId ||
        !isIncomingCallRinging(call, currentUid) ||
        !pageVisibleRef.current ||
        !soundNotifsRef.current
      ) return;
      stopRingback();
      stopFallbackRing();
      const audio = ensureRingAudio();
      const isDifferentCall = ringAudioCallIdRef.current !== call.callId;
      if (!options?.restart && !isDifferentCall && !audio.paused && !audio.ended) {
        return;
      }
      ringAudioCallIdRef.current = call.callId;
      try {
        audio.loop = true;
        audio.volume = 0.85;
        if (options?.restart || isDifferentCall || audio.paused) {
          audio.currentTime = 0;
        }

        const playPromise = audio.play();
        if (playPromise && typeof playPromise.then === 'function') {
          void playPromise.then(
            () => {
              if (ringAudioCallIdRef.current !== call.callId) return;
              if (!pageVisibleRef.current || !isIncomingCallRinging(incomingCallRef.current, currentUid)) {
                audio.pause();
                audio.currentTime = 0;
                return;
              }
              ringAudioBlockedRef.current = false;
              ringUnlockedRef.current = true;
            },
            (err: unknown) => {
              const errName = err instanceof Error ? err.name : '';
              if (ringAudioCallIdRef.current !== call.callId) return;
              if (errName === 'NotAllowedError') {
                ringAudioBlockedRef.current = true;
                startFallbackRing();
              } else if (errName !== 'AbortError' && isActivelyRingingRef.current) {
                startFallbackRing();
              }
            }
          );
        }

      } catch {
        ringAudioBlockedRef.current = true;
      }
    },
    [currentUid, ensureRingAudio, startFallbackRing, stopFallbackRing, stopRingback]
  );

  const startRingback = useCallback((call: NormalizedCallRecord) => {
    if (
      !call.callId ||
      !hasRingingParticipant(call) ||
      !pageVisibleRef.current ||
      !soundNotifsRef.current
    ) return;
    if (ringbackCallIdRef.current === call.callId && ringbackTimerRef.current !== null) return;
    stopRingback();
    ringbackCallIdRef.current = call.callId;

    stopFallbackRing();

    const playRingbackBurst = async () => {
      try {
        if (
          ringbackCallIdRef.current !== call.callId ||
          !hasRingingParticipant(call) ||
          !pageVisibleRef.current ||
          !soundNotifsRef.current
        ) return;

        const AudioCtx =
          window.AudioContext ||
          (window as typeof window & {
            webkitAudioContext?: typeof AudioContext;
          }).webkitAudioContext;

        if (!AudioCtx) return;

        let ctx = ringAudioCtxRef.current;

        if (!ctx || ctx.state === 'closed') {
          ctx = new AudioCtx();
          ringAudioCtxRef.current = ctx;
        }

        if (ctx.state === 'suspended') {
          await ctx.resume();
        }

        if (
          ringbackCallIdRef.current !== call.callId ||
          !hasRingingParticipant(call) ||
          !pageVisibleRef.current ||
          !soundNotifsRef.current
        ) return;

        if (ctx.state !== 'running') {
          ringbackHtmlFallbackRef.current = true;
          const fallbackAudio = ensureRingAudio();
          fallbackAudio.loop = true;
          fallbackAudio.volume = 0.85;
          fallbackAudio.currentTime = 0;
          await fallbackAudio.play().catch(() => {});
          if (
            ringbackCallIdRef.current !== call.callId ||
            !hasRingingParticipant(call) ||
            !pageVisibleRef.current ||
            !soundNotifsRef.current
          ) {
            fallbackAudio.pause();
            fallbackAudio.currentTime = 0;
            fallbackAudio.loop = false;
            ringbackHtmlFallbackRef.current = false;
            return;
          }
          ringbackFallbackTimeoutRef.current = window.setTimeout(() => {
            ringbackFallbackTimeoutRef.current = null;
            if (!ringbackHtmlFallbackRef.current) return;
            fallbackAudio.pause();
            fallbackAudio.currentTime = 0;
            fallbackAudio.loop = false;
            ringbackHtmlFallbackRef.current = false;
          }, 2000);
          return;
        }

        const now = ctx.currentTime;
        const gain = ctx.createGain();

        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.12, now + 0.04);
        gain.gain.setValueAtTime(0.12, now + 1.8);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 2);

        gain.connect(ctx.destination);

        const oscillators = [440, 480].map((frequency) => {
          const oscillator = ctx.createOscillator();

          oscillator.type = 'sine';
          oscillator.frequency.setValueAtTime(frequency, now);
          oscillator.connect(gain);

          oscillator.onended = () => {
            ringbackOscillatorsRef.current =
              ringbackOscillatorsRef.current.filter(
                (item) => item !== oscillator
              );

            oscillator.disconnect();
          };

          oscillator.start(now);
          oscillator.stop(now + 2);

          return oscillator;
        });

        ringbackOscillatorsRef.current.push(...oscillators);
      } catch (error) {
        console.error('[RINGBACK] Playback error:', error);
      }
    };

    void playRingbackBurst();

    ringbackTimerRef.current = window.setInterval(() => {
      if (
        ringbackCallIdRef.current !== call.callId ||
        !hasRingingParticipant(call) ||
        !pageVisibleRef.current ||
        !soundNotifsRef.current
      ) {
        stopRingback();
        return;
      }

      void playRingbackBurst();
    }, 6000);
  }, [ensureRingAudio, stopFallbackRing, stopRingback]);

  const isIncomingRinging = Boolean(incomingCallForUi && isPageVisible);
  const incomingRingingParticipantStatus = incomingCall?.participants.find(
    (participant) => participant.firebaseUid === currentUid
  )?.status;
  const incomingRingingCallId = isIncomingRinging ? incomingCall?.callId || null : null;


  // Pre-unlock ringtone element on first user interaction anywhere so async incoming socket calls ring immediately
  useEffect(() => {
    if (!authReady || !firebaseUser || ringUnlockedRef.current) return;
    const unlockAudioOnGesture = () => {
      if (ringUnlockedRef.current || isActivelyRingingRef.current) return;
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = ringAudioCtxRef.current || new AudioCtx();
          ringAudioCtxRef.current = ctx;
          if (ctx.state === 'suspended') {
            void ctx.resume().catch(() => {});
          }
        }
      } catch {
        // ignore
      }
      const audio = ensureRingAudio();
      if (!audio.paused || isActivelyRingingRef.current) {
        ringUnlockedRef.current = true;
        return;
      }
      audio.volume = 0;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        void playPromise.then(
          () => {
            ringUnlockedRef.current = true;
            if (!isActivelyRingingRef.current) {
              audio.pause();
              audio.currentTime = 0;
            }
            audio.volume = 0.85;
          },
          () => {
            audio.volume = 0.85;
          }
        );
      }
    };
    document.addEventListener('pointerdown', unlockAudioOnGesture, { capture: true, passive: true });
    document.addEventListener('keydown', unlockAudioOnGesture, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', unlockAudioOnGesture, true);
      document.removeEventListener('keydown', unlockAudioOnGesture, true);
    };
  }, [authReady, ensureRingAudio, firebaseUser]);

  const ringtoneCallId = incomingCall?.callId || activeCall?.call.callId || null;
  const ringtoneCall = ringtoneCallId
    ? activeCallsById[ringtoneCallId] ||
      (incomingCall?.callId === ringtoneCallId
        ? incomingCall
        : activeCall?.call.callId === ringtoneCallId
          ? activeCall.call
          : null)
    : null;
  const ringingActiveCall = ringtoneCall
    ? {
        call_id: ringtoneCall.callId,
        status: ringtoneCall.status,
        ring_expires_at: ringtoneCall.ringExpiresAt,
        participants: ringtoneCall.participants
      }
    : null;
  const selfParticipant = ringingActiveCall?.participants.find(
    (participant) => participant.firebaseUid === currentUid
  );

  useEffect(() => {
    const expiresAt = ringingActiveCall?.ring_expires_at
      ? Date.parse(ringingActiveCall.ring_expires_at)
      : 0;
    const shouldRing =
      ringingActiveCall?.status === 'ringing' &&
      selfParticipant?.status === 'ringing' &&
      Date.now() < expiresAt &&
      collabSettings.soundNotifs &&
      isPageVisible;
    const transition = `${ringingActiveCall?.status || ''}:${selfParticipant?.status || ''}:${ringingActiveCall?.ring_expires_at || ''}`;

    if (ringingActiveCall?.call_id && loggedRingTransitionsRef.current.get(ringingActiveCall.call_id) !== transition) {
      loggedRingTransitionsRef.current.set(ringingActiveCall.call_id, transition);
      console.info('[call-state]', {
        callId: ringingActiveCall.call_id,
        event: 'ringtone-state',
        status: ringingActiveCall.status,
        ring_expires_at: ringingActiveCall.ring_expires_at
      });
    }

    const activeSession = activeCallRef.current;
    const ringingCall = ringingActiveCall?.call_id
      ? activeCallsByIdRef.current[ringingActiveCall.call_id] ||
        (incomingCallRef.current?.callId === ringingActiveCall.call_id
          ? incomingCallRef.current
          : activeSession && activeSession.call.callId === ringingActiveCall.call_id
            ? activeSession.call
            : null)
      : null;
    if (!shouldRing || !ringingActiveCall?.call_id || !ringingCall) {
      isActivelyRingingRef.current = false;
      stopRingtone();
      return;
    }

    const leaseKey = `collab.call.ringtone.${ringingActiveCall.call_id}`;
    const claimLease = () => {
      try {
        const existing = JSON.parse(localStorage.getItem(leaseKey) || 'null') as
          | { owner?: unknown; expiresAt?: unknown }
          | null;
        if (
          existing &&
          existing.owner !== RINGTONE_TAB_ID &&
          Number(existing.expiresAt) > Date.now()
        ) return false;
        localStorage.setItem(leaseKey, JSON.stringify({
          owner: RINGTONE_TAB_ID,
          expiresAt: Date.now() + 7000
        }));
        const confirmed = JSON.parse(localStorage.getItem(leaseKey) || 'null') as
          | { owner?: unknown }
          | null;
        return confirmed?.owner === RINGTONE_TAB_ID;
      } catch {
        return true;
      }
    };
    const releaseLease = () => {
      try {
        const current = JSON.parse(localStorage.getItem(leaseKey) || 'null') as
          | { owner?: unknown }
          | null;
        if (current?.owner === RINGTONE_TAB_ID) localStorage.removeItem(leaseKey);
      } catch {
        // Storage may be unavailable in private browsing contexts.
      }
    };

    if (!claimLease()) {
      isActivelyRingingRef.current = false;
      stopRingtone();
      return;
    }

    isActivelyRingingRef.current = true;
    startRingtone(ringingCall, { restart: false });
    let leaseTimer: number | null = null;
    leaseTimer = window.setInterval(() => {
      if (!claimLease()) {
        isActivelyRingingRef.current = false;
        stopRingtone();
        if (leaseTimer !== null) window.clearInterval(leaseTimer);
      }
    }, 2500);

    const retryBlockedRingtone = () => {
      if (
        !pageVisibleRef.current ||
        incomingCallRef.current?.callId !== ringingActiveCall.call_id ||
        !isIncomingCallRinging(incomingCallRef.current, currentUid)
      ) return;
      const audio = ringAudioRef.current;
      if (!audio) {
        startRingtone(ringingCall, { restart: false });
        return;
      }
      if (!ringAudioBlockedRef.current && !audio.paused) return;
      audio.volume = 0.85;
      try {
        void audio.play().then(
          () => {
            if (ringAudioCallIdRef.current !== ringingActiveCall.call_id) return;
            if (
              !pageVisibleRef.current ||
              !isIncomingCallRinging(incomingCallRef.current, currentUid)
            ) {
              audio.pause();
              audio.currentTime = 0;
              return;
            }
            ringAudioBlockedRef.current = false;
            ringUnlockedRef.current = true;
          },
          (error: unknown) => {
            const errorName = error instanceof Error ? error.name : '';
            if (errorName && errorName !== 'NotAllowedError' && errorName !== 'AbortError') {
              startFallbackRing();
            }
          }
        );
      } catch {
        ringAudioBlockedRef.current = true;
      }
    };
    document.addEventListener('pointerdown', retryBlockedRingtone);
    document.addEventListener('keydown', retryBlockedRingtone);

    let expiryTimer: number | null = null;
    const recheckExpiry = () => {
      const remainingMs = expiresAt - Date.now();
      if (remainingMs <= 0) {
        isActivelyRingingRef.current = false;
        stopRingtone();
        releaseLease();
        return;
      }
      expiryTimer = window.setTimeout(recheckExpiry, Math.min(remainingMs, 1000));
    };
    expiryTimer = window.setTimeout(recheckExpiry, Math.min(expiresAt - Date.now(), 1000));

    return () => {
      isActivelyRingingRef.current = false;
      if (expiryTimer !== null) window.clearTimeout(expiryTimer);
      if (leaseTimer !== null) window.clearInterval(leaseTimer);
      document.removeEventListener('pointerdown', retryBlockedRingtone);
      document.removeEventListener('keydown', retryBlockedRingtone);
      releaseLease();
      stopRingtone();
    };
  }, [
    collabSettings.soundNotifs,
    currentUid,
    isPageVisible,
    ringingActiveCall?.call_id,
    ringingActiveCall?.status,
    ringingActiveCall?.ring_expires_at,
    selfParticipant?.status,
    startFallbackRing,
    startRingtone,
    stopRingtone
  ]);

  const activeCallForRingbackId = activeCall?.call.callId || null;
  const activeCallForRingbackStatus = activeCall?.call.status;
  const activeCallForRingbackExpiry = activeCall?.call.ringExpiresAt;
  const isActiveCallOutgoing = Boolean(activeCall?.isOutgoing);
  const hasActiveRingingParticipant = Boolean(
    activeCall?.call.participants.some((participant) => participant.status === 'ringing')
  );

  useEffect(() => {
    const ringingCall = activeCallRef.current?.call;
    const canRing =
      ringingCall &&
      isActiveCallOutgoing &&
      activeCallForRingbackStatus === 'ringing' &&
      hasActiveRingingParticipant &&
      hasRingingParticipant(ringingCall);
    if (canRing && ringingCall && collabSettings.soundNotifs && isPageVisible) {
      startRingback(ringingCall);
    } else {
      stopRingback();
    }
  }, [
    collabSettings.soundNotifs,
    isPageVisible,
    activeCallForRingbackId,
    activeCallForRingbackStatus,
    activeCallForRingbackExpiry,
    isActiveCallOutgoing,
    hasActiveRingingParticipant,
    startRingback,
    stopRingback
  ]);

  const cleanupCallState = useCallback(() => {
    stopRingtone();
  }, [stopRingtone]);

  useEffect(() => () => {
    stopRingtone();
    const audioContext = ringAudioCtxRef.current;
    ringAudioCtxRef.current = null;
    if (audioContext && audioContext.state !== 'closed') {
      void audioContext.close().catch(() => {});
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
        const shouldLoadCallHistory = ['direct', 'dm', 'group'].includes(
          String(conversationType || '').toLowerCase()
        );
        const [msgRes, callRes] = await Promise.all([
          api.get(`/messages/conversations/${encodeURIComponent(conversationId)}/messages?limit=100`),
          shouldLoadCallHistory
            ? api
                .get(`/messages/conversations/${encodeURIComponent(conversationId)}/calls?limit=100`)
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

  // Socket.IO call-room membership is retained for call presence and stale-call cleanup.
  const waitForConnectedSocket = useCallback((timeoutMs = 8000) => {
    return new Promise<SocketIoClient>((resolve, reject) => {
      const startMs = Date.now();
      const poll = () => {
        const socket = socketRef.current;
        if (socket?.connected) {
          resolve(socket);
          return;
        }
        if (Date.now() - startMs >= timeoutMs) {
          reject(new Error('Call signaling is unavailable.'));
          return;
        }
        window.setTimeout(poll, 120);
      };
      poll();
    });
  }, []);

  const joinCallRoomSocket = useCallback(
    async (callId: string) => {
      const socket = socketRef.current?.connected
        ? socketRef.current
        : await waitForConnectedSocket(6000);
      await new Promise<void>((resolve, reject) => {
        const timeout = window.setTimeout(() => {
          reject(new Error('Unable to connect to the call. Please try again.'));
        }, 10000);
        socket.emit('call:join', callId, (rawResponse: unknown) => {
          window.clearTimeout(timeout);
          const response = toRecord(rawResponse);
          if (response.success) resolve();
          else reject(new Error(typeof response.message === 'string' ? response.message : 'Unable to join the call.'));
        });
      });
    },
    [waitForConnectedSocket]
  );

  const startCall = useCallback(
    async (callType: 'audio' | 'video', targetConv?: Conversation | null) => {
      const conv = targetConv || activeConversation;
      if (!conv) {
        setCallError('Select a conversation before starting a call.');
        return;
      }
      if (activeCallRef.current || startingCallRef.current || incomingCallRef.current) return;

      const seq = startCallSeqRef.current + 1;
      startCallSeqRef.current = seq;
      startCallCancelledRef.current = false;

      const remoteParticipants = (conv.participants || [])
        .filter((participant) => participant.firebaseUid && participant.firebaseUid !== currentUid)
        .map((participant) => {
          const name = participant.name || 'Teammate';
          return {
            firebaseUid: participant.firebaseUid || '',
            name,
            initials: participant.initials || getUserInitials(name),
            profileImage: resolvePersonProfileImage(
              participant.firebaseUid,
              getAvatarSource(participant),
              conv.id
            )
          };
        });
      const isGroupConv =
        String(conv.type || '').toLowerCase() === 'group' || remoteParticipants.length > 1;
      const primaryPartner = remoteParticipants[0];

      setCallError('');
      setIncomingCall(null);
      setStartingCall({
        callType,
        conversationName: (!isGroupConv && primaryPartner?.name) || conv.name || 'Team call',
        profileImage: !isGroupConv ? primaryPartner?.profileImage : undefined,
        initials: !isGroupConv
          ? primaryPartner?.initials || getUserInitials(conv.name || 'TC')
          : getUserInitials(conv.name || 'GC'),
        isGroup: isGroupConv,
        participants: remoteParticipants.slice(0, 4)
      });

      let createdCall: NormalizedCallRecord | null = null;
      try {
        if (startCallCancelledRef.current || startCallSeqRef.current !== seq) {
          cleanupCallState();
          setStartingCall(null);
          return;
        }

        let targetConvId = conv.id;
        let res: UnknownRecord | null = null;
        try {
          res = (await api.post(
            `/messages/conversations/${encodeURIComponent(targetConvId)}/calls`,
            { callType }
          )) as UnknownRecord;
        } catch (err: unknown) {
          const apiErr = err instanceof ApiError ? err : null;
          if (apiErr?.status === 409 && apiErr.code === 'CALL_ALREADY_ACTIVE') {
            const errorPayload = toRecord(apiErr.payload);
            const errorData = toRecord(errorPayload.data);
            const activeCall = enrichCallRecord(errorData.activeCall);
            const selfParticipant = activeCall.participants.find(
              (participant) => participant.firebaseUid === currentUid
            );
            if (activeCall.callId && selfParticipant?.status === 'accepted') {
              recordCallStateVersion(activeCall);
              const restoredSession: ActiveCallSession = {
                call: activeCall,
                isOutgoing: activeCall.initiatorUid === currentUid,
                startedAtMs: activeCall.answeredAt
                  ? Date.parse(activeCall.answeredAt)
                  : Date.now(),
                elapsedSeconds: 0,
                statusText: 'Connecting…',
                canInvite: activeCall.participants.filter((participant) =>
                  ['ringing', 'accepted'].includes(participant.status || '')
                ).length < 4
              };
              setStartingCall(null);
              setActiveCall(restoredSession);
              void joinCallRoomSocket(activeCall.callId).catch((error) => {
                console.error('Unable to join existing call after start conflict:', error);
              });
              return;
            }
            if (
              activeCall.callId &&
              activeCall.initiatorUid !== currentUid &&
              isIncomingCallRinging(activeCall, currentUid)
            ) {
              recordCallStateVersion(activeCall);
              incomingCallRef.current = activeCall;
              setStartingCall(null);
              setIncomingCall(activeCall);
              return;
            }
          }
          if (apiErr?.status === 404 && (conv.type === 'direct' || conv.type === 'dm')) {
            const partner = (conv.participants || []).find((p) => p.firebaseUid !== currentUid);
            if (partner?.firebaseUid) {
              const recreated = await api.post('/messages/conversations', {
                type: 'direct',
                projectId: conv.projectId || null,
                memberFirebaseUids: [partner.firebaseUid]
              });
              const nextConv = toRecord(recreated?.data?.conversation);
              const nextId = nextConv.conversation_id || nextConv.id;
              if (nextId) {
                targetConvId = String(nextId);
                res = (await api.post(
                  `/messages/conversations/${encodeURIComponent(targetConvId)}/calls`,
                  { callType }
                )) as UnknownRecord;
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

        const resData = toRecord(res?.data);
        createdCall = enrichCallRecord(resData.call || res?.call || {});
        if (!createdCall.conversationType && conv.type) {
          createdCall.conversationType = String(conv.type).toLowerCase();
        }
        if (!createdCall.conversationName && (conv.name || conv.title)) {
          createdCall.conversationName = String(conv.name || conv.title);
        }

        if (startCallCancelledRef.current || startCallSeqRef.current !== seq) {
          cleanupCallState();
          setStartingCall(null);
          if (createdCall.callId) {
            await api
              .post(
                `/messages/conversations/${encodeURIComponent(createdCall.conversationId)}/calls/${encodeURIComponent(createdCall.callId)}/end`,
                {}
              )
              .catch(() => {});
          }
          return;
        }

        setStartingCall(null);
        const initialActiveSession: ActiveCallSession = {
          call: createdCall,
          isOutgoing: true,
          startedAtMs: null,
          elapsedSeconds: 0,
          statusText: 'Ringing…',
          canInvite: createdCall.participants.length < 4
        };
        setActiveCall(initialActiveSession);

        try {
          await joinCallRoomSocket(createdCall.callId);
        } catch (error) {
          console.error('Call started, but call-room signaling could not connect:', error);
        }
        const currentSession = activeCallRef.current as ActiveCallSession | null;
        if (!currentSession || currentSession.call.callId !== createdCall.callId) {
          return;
        }

        setActiveCall((previous) => {
          if (!previous || previous.call.callId !== createdCall?.callId) return previous;
          const keepAccepted = isCallStatusConnected(previous.call.status);
          const refreshedCall: NormalizedCallRecord = {
            ...createdCall,
            ...previous.call,
            status: keepAccepted ? previous.call.status : createdCall.status,
            participants: previous.call.participants
          };
          return {
            ...previous,
            call: refreshedCall
          };
        });

      } catch (err: unknown) {
        const wasCancelled = startCallCancelledRef.current || startCallSeqRef.current !== seq;
        setStartingCall(null);
        if (createdCall?.callId && !wasCancelled) {
          const currentSession = activeCallRef.current as ActiveCallSession | null;
          if (currentSession?.call.callId !== createdCall.callId) {
            setActiveCall({
              call: createdCall,
              isOutgoing: true,
              startedAtMs: null,
              elapsedSeconds: 0,
              statusText: 'Ringing…',
              canInvite: createdCall.participants.length < 4
            });
          }
          console.error('Call was created, but local setup did not complete:', err);
          return;
        }
        cleanupCallState();
        setActiveCall(null);
        if (!wasCancelled) {
          setCallError(getErrorMessage(err, 'Unable to start the call.'));
        }
      }
    },
    [
      activeConversation,
      cleanupCallState,
      currentUid,
      enrichCallRecord,
      joinCallRoomSocket,
      recordCallStateVersion,
      refreshConversations,
      resolvePersonProfileImage,
      selectConversation,
      setActiveCall,
      setIncomingCall
    ]
  );

  const acceptIncomingCall = useCallback(async () => {
    const incoming = incomingCallRef.current;
    if (!incoming || acceptingCallRef.current) return;
    if (!isIncomingCallRinging(incoming, currentUid)) {
      incomingCallRef.current = null;
      setIncomingCall(null);
      stopRingtone();
      return;
    }
    acceptingCallRef.current = true;
    incomingCallRef.current = null;
    setIncomingCall(null);
    stopRingtone();
    setCallError('');
    let acceptedCallId: string | null = null;
    try {
      const res = await api.post(
        `/messages/conversations/${encodeURIComponent(incoming.conversationId)}/calls/${encodeURIComponent(incoming.callId)}/accept`,
        {}
      );
      acceptedCallId = incoming.callId;
      const responseCall = toRecord(res?.data?.call);
      const call = enrichCallRecord({
        ...incoming,
        ...responseCall,
        conversation_type:
          responseCall.conversation_type || incoming.conversationType || undefined,
        status: 'accepted',
        participants: responseCall.participants || res?.data?.participants || incoming.participants
      });
      setIncomingCall(null);
      setActiveCall({
        call,
        isOutgoing: false,
        startedAtMs: Date.now(),
        elapsedSeconds: 0,
        statusText: 'Connecting…',
        canInvite: call.participants.length < 4
      });
      try {
        await joinCallRoomSocket(call.callId);
      } catch (error) {
        console.error('Call accepted, but call-room signaling could not connect:', error);
      }
    } catch (err: unknown) {
      if (acceptedCallId !== null) {
        console.error('Call was accepted, but local setup did not complete:', err);
        return;
      }
      cleanupCallState();
      setIncomingCall(null);
      setActiveCall(null);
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
      setCallError(getErrorMessage(err, 'Unable to answer the call.'));
    } finally {
      acceptingCallRef.current = false;
    }
  }, [
    cleanupCallState,
    currentUid,
    enrichCallRecord,
    joinCallRoomSocket,
    setActiveCall,
    setIncomingCall,
    stopRingtone
  ]);

  const declineIncomingCall = useCallback(async () => {
    const incoming = incomingCallRef.current;
    if (!incoming) return;
    incomingCallRef.current = null;
    stopRingtone();
    cleanupCallState();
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
        getErrorMessage(error, 'Unable to tell other participants you declined.'),
        'error'
      );
    }
  }, [cleanupCallState, setActiveCall, setIncomingCall, showDashboardToast, stopRingtone]);

  const joinOngoingCall = useCallback(
    async (targetCall: NormalizedCallRecord) => {
      if (activeCallRef.current || joiningCallRef.current) return;
      const convType = String(
        targetCall.conversationType ||
          conversationsRef.current.find((c) => c.id === targetCall.conversationId)?.type ||
          ''
      ).toLowerCase();
      if (convType !== 'group') {
        setCallError('Joining an ongoing call is only available in group conversations.');
        return;
      }
      joiningCallRef.current = true;
      stopRingtone();
      setCallError('');
      let joinedCallId: string | null = null;
      try {
        const res = await api.post(
          `/messages/conversations/${encodeURIComponent(targetCall.conversationId)}/calls/${encodeURIComponent(targetCall.callId)}/join`,
          {}
        );
        joinedCallId = targetCall.callId;
        const responseCall = toRecord(res?.data?.call);
        const call = enrichCallRecord({
          ...targetCall,
          ...responseCall,
          conversation_type:
            responseCall.conversation_type || targetCall.conversationType || 'group',
          participants:
            res?.data?.participants || responseCall.participants || targetCall.participants
        });
        setIncomingCall(null);
        setActiveCall({
          call,
          isOutgoing: false,
          startedAtMs: Date.now(),
          elapsedSeconds: 0,
          statusText: 'Connecting…',
          canInvite: call.participants.length < 4
        });
        try {
          await joinCallRoomSocket(call.callId);
        } catch (error) {
          console.error('Call joined, but call-room signaling could not connect:', error);
        }
      } catch (err: unknown) {
        if (joinedCallId !== null) {
          console.error('Call was joined, but local setup did not complete:', err);
          return;
        }
        cleanupCallState();
        setActiveCall(null);
        if (activeConversationIdRef.current === targetCall.conversationId) {
          void fetchConversationThread(targetCall.conversationId);
        }
        setCallError(getErrorMessage(err, 'Unable to join the call.'));
      } finally {
        joiningCallRef.current = false;
      }
    },
    [
      cleanupCallState,
      enrichCallRecord,
      fetchConversationThread,
      joinCallRoomSocket,
      setActiveCall,
      setIncomingCall,
      stopRingtone
    ]
  );

  const hangUpCall = useCallback(async () => {
    const cur = activeCallRef.current;
    if (!cur) {
      // Handle cancelling while still acquiring media / starting outgoing call
      startCallCancelledRef.current = true;
      startCallSeqRef.current += 1;
      cleanupCallState();
      setStartingCall(null);
      return;
    }
    const { call } = cur;
    cleanupCallState();
    setActiveCall(null);
    setStartingCall(null);
    try {
      const otherAcceptedCount = call.participants.filter(
        (participant) =>
          participant.firebaseUid !== currentUid &&
          String(participant.status || '').toLowerCase() === 'accepted'
      ).length;
      if (!isMultiPartyCall(call) || call.status === 'ringing' || otherAcceptedCount <= 1) {
        await api.post(
          `/messages/conversations/${encodeURIComponent(call.conversationId)}/calls/${encodeURIComponent(call.callId)}/end`,
          {}
        );
      } else {
        await api.post(`/messages/calls/${encodeURIComponent(call.callId)}/leave`, {});
      }
      try {
        socketRef.current?.emit('call:leave', call.callId);
      } catch (error) {
        console.error('Unable to leave the call signaling room:', error);
      }
      if (activeConversationIdRef.current === call.conversationId) {
        void fetchConversationThread(call.conversationId);
      }
    } catch (error: unknown) {
      if (isInactiveCallError(error)) {
        if (activeConversationIdRef.current === call.conversationId) {
          void fetchConversationThread(call.conversationId);
        }
        return;
      }
      showDashboardToast(
        getErrorMessage(error, 'Could not notify other participants that you left the call.'),
        'error'
      );
    }
  }, [cleanupCallState, currentUid, fetchConversationThread, setActiveCall, showDashboardToast]);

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
        const updatedCall = res?.data?.call ? enrichCallRecord(res.data.call) : null;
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
      } catch (err: unknown) {
        showDashboardToast(getErrorMessage(err, 'Unable to invite teammates.'), 'error');
      }
    },
    [enrichCallRecord, setActiveCall, showDashboardToast]
  );

  // Expiry timer for incoming and outgoing ringing calls, keyed by call_id.
  const activeCallId = activeCall?.call.callId || null;
  const activeCallCallStatus = activeCall?.call.status;
  const isOutgoingCall = Boolean(activeCall?.isOutgoing);
  const activeCallRingExpiresAt = activeCall?.call.ringExpiresAt;
  const activeRingingParticipantIds = activeCall?.call.participants
    .filter((participant) => participant.status === 'ringing')
    .map((participant) => participant.firebaseUid)
    .sort()
    .join(',');

  useEffect(() => {
    if (!isPageVisible) return;
    const latestIncomingCall = incomingCallRef.current;
    const latestActiveCall = activeCallRef.current;
    const activeOutgoingCall = latestActiveCall?.isOutgoing &&
      latestActiveCall.call.status === 'ringing' &&
      latestActiveCall.call.participants.some((participant) => participant.status === 'ringing')
      ? latestActiveCall.call
      : null;
    const eligibleIncomingCall = isIncomingCallRinging(latestIncomingCall, currentUid)
      ? latestIncomingCall
      : null;
    const expiringCall = eligibleIncomingCall || activeOutgoingCall;
    if (!expiringCall) {
      if (latestIncomingCall) {
        incomingCallRef.current = null;
        setIncomingCall(null);
      }
      return;
    }

    const callId = expiringCall.callId;
    const conversationId = expiringCall.conversationId;
    const expiresAt = Date.parse(expiringCall.ringExpiresAt || '');
    if (!callId || !Number.isFinite(expiresAt)) return;

    let cancelled = false;
    let timer: number | null = null;
    const expireCall = () => {
      if (cancelled) return;
      const remainingMs = expiresAt - Date.now();
      if (remainingMs > 0) {
        timer = window.setTimeout(expireCall, remainingMs + 20);
        return;
      }
      stopRingtone();
      if (incomingCallRef.current?.callId === callId) {
        incomingCallRef.current = null;
        setIncomingCall(null);
      }

      const currentActive = activeCallRef.current;
      if (currentActive?.call.callId !== callId || !currentActive.isOutgoing) {
        if (activeConversationIdRef.current === conversationId) {
          void fetchConversationThread(conversationId);
        }
        return;
      }
      setActiveCall((previous) =>
        previous?.call.callId === callId ? { ...previous, statusText: 'Connecting…' } : previous
      );

      void (async () => {
        try {
          await api.post(
            `/messages/conversations/${encodeURIComponent(conversationId)}/calls/${encodeURIComponent(callId)}/missed`,
            {}
          );
          if (cancelled || activeCallRef.current?.call.callId !== callId) return;
          cleanupCallState();
          setActiveCall(null);
          if (activeConversationIdRef.current === conversationId) {
            void fetchConversationThread(conversationId);
          }
        } catch (error) {
          if (cancelled) return;
          if (isInactiveCallError(error)) {
            if (activeCallRef.current?.call.callId === callId) setActiveCall(null);
            return;
          }
          console.error('Unable to finalize missed outgoing call:', error);
          if (activeCallRef.current?.call.callId === callId) {
            cleanupCallState();
            setActiveCall(null);
            setCallError('The call timed out, and the server could not confirm its final status.');
          }
        }
      })();
    };
    timer = window.setTimeout(expireCall, Math.max(0, expiresAt - Date.now()) + 20);

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [
    activeCallId,
    activeCallCallStatus,
    isOutgoingCall,
    activeCallRingExpiresAt,
    activeRingingParticipantIds,
    cleanupCallState,
    currentUid,
    fetchConversationThread,
    incomingRingingCallId,
    incomingCall?.status,
    incomingCall?.ringExpiresAt,
    incomingRingingParticipantStatus,
    isPageVisible,
    setActiveCall,
    setIncomingCall,
    stopRingtone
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
      api.get('/messages/calls/active'),
      recentConversationId
        ? api.get(`/messages/conversations/${encodeURIComponent(recentConversationId)}/calls?limit=100`).catch(() => null)
        : Promise.resolve(null)
    ])
      .then(([response, recentResponse]) => {
        if (!pageVisibleRef.current) return;
        if (recentResponse && activeConversationIdRef.current === recentConversationId) {
          const recentCalls: NormalizedCallRecord[] = Array.isArray(recentResponse?.data?.calls)
            ? recentResponse.data.calls.map(enrichCallRecord)
            : [];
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
            setActiveCall((previous) => previous?.call.callId === currentId
              ? {
                  ...previous,
                  call: snapshot,
                  statusText: snapshot.status === 'active'
                    ? 'Connected'
                    : ['accepted', 'active'].includes(snapshot.status)
                      ? 'Connecting…'
                      : previous.statusText
                }
              : previous);
          } else if (
            currentId === activeIdAtRequest &&
            startCallSeqRef.current === startSequenceAtRequest &&
            (callStateVersionsRef.current.get(currentId) ?? 0) <=
              (versionsAtRequest.get(currentId) ?? 0) &&
            !startingCallRef.current
          ) {
            cleanupCallState();
            setActiveCall(null);
          }
        }

        const currentIncoming = incomingCallRef.current;
        if (currentIncoming) {
          const snapshot = callsById.get(currentIncoming.callId);
          if (snapshot && isIncomingCallRinging(snapshot, currentUid)) {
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

        if (activeCallRef.current || startingCallRef.current) return;
        const acceptedSnapshot = calls.find((call) =>
          ['accepted', 'active'].includes(call.status) && call.participants.some(
            (participant) =>
              participant.firebaseUid === currentUid &&
              ['accepted', 'active'].includes(String(participant.status || '').toLowerCase())
          )
        );
        if (acceptedSnapshot) {
          const restoredSession: ActiveCallSession = {
            call: acceptedSnapshot,
            isOutgoing: acceptedSnapshot.initiatorUid === currentUid,
            startedAtMs: acceptedSnapshot.answeredAt
              ? Date.parse(acceptedSnapshot.answeredAt)
              : Date.now(),
            elapsedSeconds: 0,
            statusText: acceptedSnapshot.status === 'active' ? 'Connected' : 'Connecting…',
            canInvite: acceptedSnapshot.participants.filter((participant) =>
              ['ringing', 'accepted'].includes(participant.status || '')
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
          call.initiatorUid !== currentUid && isIncomingCallRinging(call, currentUid)
        );
        if (incomingSnapshot) {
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
      callStateVersionsRef.current.clear();
      cleanupCallState();
    });
    return () => {
      unsubscribeAuth();
    };
  }, [cleanupCallState, setActiveCall, setIncomingCall]);

  // Initial load + Presence Heartbeat + Socket.IO connection
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    let cancelled = false;
    let presenceTimer: number | null = null;
    let conversationsRefreshTimer: number | null = null;
    let tokenRefreshedOnce = false;

    const unsubscribeToken = onIdTokenChanged(firebaseAuth, (user) => {
      if (!user) {
        latestIdTokenRef.current = '';
        return;
      }
      void user.getIdToken().then(
        (token) => {
          if (!cancelled) latestIdTokenRef.current = token;
        },
        () => {}
      );
    });

    void Promise.resolve().then(() => {
      if (!cancelled) {
        return refreshConversations({ selectLatest: true });
      }
      return undefined;
    }).catch(() => {});

    const sendPresence = (isOnline: boolean) => {
      if (!firebaseUser) return;
      void firebaseUser.getIdToken().then(
        (token) => {
          latestIdTokenRef.current = token;
        },
        () => {}
      );
      api.post('/messages/presence', { isOnline }).catch(() => {});
    };

    sendPresence(true);
    presenceTimer = window.setInterval(() => {
      if (!cancelled) sendPresence(true);
    }, 25000);
    conversationsRefreshTimer = window.setInterval(() => {
      if (!cancelled && document.visibilityState === 'visible') {
        void refreshConversations({ silent: true });
      }
    }, 45000);

    const handleVisibilityChange = () => {
      if (cancelled) return;
      const isVisible = document.visibilityState === 'visible';
      pageVisibleRef.current = isVisible;
      setIsPageVisible(isVisible);
      if (!isVisible) {
        stopRingtone();
        stopRingback();
        return;
      }
      sendPresence(true);
      void refreshConversations({ silent: true });
      void reconcileActiveCalls();
    };

    const handlePageHide = () => {
      pageVisibleRef.current = false;
      setIsPageVisible(false);
      stopRingtone();
      stopRingback();
      const token = latestIdTokenRef.current;
      const socket = socketRef.current;
      const activeSession = activeCallRef.current;
      if (activeSession?.call?.callId && token) {
        const curCall = activeSession.call;
        const otherAcceptedCount = curCall.participants.filter(
          (participant) =>
            participant.firebaseUid !== firebaseUser.uid &&
            String(participant.status || '').toLowerCase() === 'accepted'
        ).length;
        const path =
          !isMultiPartyCall(curCall) || curCall.status === 'ringing' || otherAcceptedCount <= 1
            ? `/messages/conversations/${encodeURIComponent(curCall.conversationId)}/calls/${encodeURIComponent(curCall.callId)}/end`
            : `/messages/calls/${encodeURIComponent(curCall.callId)}/leave`;
        void fetch(`${apiBaseUrl}/api${path}`, {
          method: 'POST',
          keepalive: true,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
          },
          body: '{}'
        }).catch(() => {});
        socket?.emit('call:leave', curCall.callId);
      }
      void markCurrentUserOffline({
        keepalive: true,
        socketId: socket?.id || null,
        token
      }).catch(() => {});
      socket?.disconnect();
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      const isVisible = document.visibilityState === 'visible';
      pageVisibleRef.current = isVisible;
      setIsPageVisible(isVisible);
      if (event.persisted && !cancelled) {
        sendPresence(true);
        if (socketRef.current && !socketRef.current.connected) {
          socketRef.current.connect();
        }
        void refreshConversations({ silent: true });
        void reconcileActiveCalls();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);

    (async () => {
      try {
        await loadSocketIoClient();
        if (cancelled || !window.io) return;
        const token = await firebaseUser.getIdToken();
        if (cancelled) return;
        latestIdTokenRef.current = token;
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
          sendPresence(true);
          void reconcileActiveCalls();
          const conversationId = activeConversationIdRef.current;
          if (conversationId) socket.emit('conversation:join', conversationId);
          const currentCall = activeCallRef.current;
          if (
            currentCall?.call.participants.some(
              (participant) =>
                participant.firebaseUid === firebaseUser.uid && participant.status === 'accepted'
            )
          ) {
            joinCallRoomSocket(currentCall.call.callId)
              .catch((error) => {
                console.error('Unable to restore call presence after reconnect:', error);
              });
          }
        });

        socket.on('connect_error', async (rawErr: unknown) => {
          const err = toRecord(rawErr);
          if (!tokenRefreshedOnce && /auth|token|expired/i.test(String(err.message || ''))) {
            tokenRefreshedOnce = true;
            try {
              const freshToken = await firebaseUser.getIdToken(true);
              latestIdTokenRef.current = freshToken;
              socket.auth = { token: freshToken };
              socket.connect();
            } catch {
              // ignore
            }
          }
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
            selectConversation(null);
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
                lastMessageText: String(
                  payload.body || (payload.has_attachments ? 'Attachment' : '')
                ),
                lastMessageAt: String(payload.created_at || new Date().toISOString()),
                unreadCount: (Number(conversation.unreadCount) || 0) + 1
              };
            });
            if (!foundConversation) {
              refreshConversations({ selectLatest: false, silent: true }).catch(() => {});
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
              refreshConversations({ selectLatest: false, silent: true }).catch(() => {});
            }
            return next.sort(
              (a, b) =>
                new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime()
            );
          });

          if (viewingThisThread && msg.senderFirebaseUid !== firebaseUser.uid) {
            void markConversationRead(convId);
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
          if (!conversationId || !readerUid || readerUid === firebaseUser.uid) return;
          const readAt = String(payload.read_at || payload.readAt || new Date().toISOString());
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

        socket.on('call:invite', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const callInput = toRecord(payload.call || payload);
          if (!callInput.call_id && typeof payload.roomName === 'string') {
            callInput.call_id = payload.roomName;
          }
          const call = enrichCallRecord(callInput);
          if (!call.callId || call.initiatorUid === firebaseUser.uid) return;
          if (isOlderCallState(call.callId, call.stateVersion ?? payload.state_version)) return;
          if (!isIncomingCallRinging(call, firebaseUser.uid)) return;

          const existingCall = activeCallRef.current?.call;
          const existingIncoming = incomingCallRef.current;
          const existingStarting = startingCallRef.current;
          if (
            (existingCall && existingCall.callId !== call.callId) ||
            (existingIncoming && existingIncoming.callId !== call.callId) ||
            existingStarting
          ) {
            socket.emit('call:busy', { callId: call.callId });
            void api.post(
              `/messages/conversations/${encodeURIComponent(call.conversationId)}/calls/${encodeURIComponent(call.callId)}/decline`,
              {}
            ).catch(() => {});
            return;
          }

          const participant = call.participants.find(
            (item) => item.firebaseUid === firebaseUser.uid
          );
          if (!participant || participant.status !== 'ringing') return;
          incomingCallRef.current = call;
          setIncomingCall(call);
        });

        socket.on('call:accept', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const call = enrichCallRecord(payload.call || payload);
          const callId = call.callId || String(payload.roomName || payload.callId || '');
          if (isOlderCallState(callId, call.stateVersion ?? payload.state_version)) return;
          if (!callId || activeCallRef.current?.call.callId !== callId) return;
          setActiveCall((previous) =>
            previous && previous.call.callId === callId
              ? {
                  ...previous,
                  call: { ...previous.call, ...call, status: 'accepted' },
                  startedAtMs: previous.startedAtMs || Date.now(),
                  statusText: 'Connecting…'
                }
              : previous
          );
        });

        socket.on('call:busy', (rawPayload: unknown) => {
          const payload = toRecord(rawPayload);
          const callId = String(payload.callId || payload.roomName || '');
          if (activeCallRef.current?.call.callId !== callId) return;
          setCallError('A participant is busy and declined the call.');
        });

        const handleTerminalCallSignal = (event: 'call:decline' | 'call:cancel' | 'call:end') =>
          (rawPayload: unknown) => {
            const payload = toRecord(rawPayload);
            const call = enrichCallRecord(payload.call || payload);
            const callId = call.callId || String(payload.callId || payload.roomName || '');
            if (!callId) return;
            if (isOlderCallState(callId, call.stateVersion ?? payload.state_version)) return;

            if (incomingCallRef.current?.callId === callId) {
              incomingCallRef.current = null;
              setIncomingCall(null);
            }
            if (activeCallRef.current?.call.callId === callId) {
              const isGroupParticipantDecline =
                event === 'call:decline' && call.status !== 'declined' && call.status !== 'ended';
              if (!isGroupParticipantDecline) {
                setActiveCall(null);
              }
            }
          };

        socket.on('call:decline', handleTerminalCallSignal('call:decline'));
        socket.on('call:cancel', handleTerminalCallSignal('call:cancel'));
        socket.on('call:end', handleTerminalCallSignal('call:end'));

        socket.on('call:updated', (rawPayload: unknown) => {
          try {
            const payload = toRecord(rawPayload);
            const call = enrichCallRecord(payload.call || payload);
            if (!call.callId) return;
            if (isOlderCallState(call.callId, call.stateVersion ?? payload.state_version)) return;

            if (
              ['declined', 'missed', 'ended'].includes(call.status) ||
              (call.status === 'accepted' && Boolean(call.endedAt))
            ) {
              const refreshCallState =
                activeViewRef.current === 'Messages' &&
                activeConversationIdRef.current === call.conversationId
                  ? markCallHistoryRead(call.conversationId).then(() =>
                      refreshConversations({ silent: true })
                    )
                  : refreshConversations({ silent: true });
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

            const isCurrentUserRinging = isIncomingCallRinging(call, firebaseUser.uid);

            if (
              isCurrentUserRinging &&
              call.initiatorUid !== firebaseUser.uid &&
              !activeCallRef.current &&
              !startingCallRef.current
            ) {
              incomingCallRef.current = call;
              setIncomingCall(call);
            } else if (
              incomingCallRef.current?.callId === call.callId &&
              !isCurrentUserRinging
            ) {
              incomingCallRef.current = null;
              setIncomingCall(null);
            }

            if (activeCallRef.current?.call.callId === call.callId) {
              const selfEnded =
                receivingParticipant &&
                ['left', 'declined', 'missed', 'ended'].includes(
                  String(receivingParticipant.status || '')
                );
              if (
                ['ended', 'missed', 'declined'].includes(call.status) ||
                Boolean(call.endedAt) ||
                selfEnded
              ) {
                setActiveCall(null);
              } else {
                setActiveCall((prev) =>
                  prev
                    ? {
                        ...prev,
                        call: {
                          ...prev.call,
                          ...call,
                          participants: call.participants.length
                            ? call.participants
                            : prev.call.participants
                        },
                        startedAtMs:
                          prev.startedAtMs || (isCallStatusConnected(call.status) ? Date.now() : null),
                        statusText:
                          call.status === 'active'
                            ? 'Connected'
                            : call.status === 'accepted'
                              ? 'Connecting…'
                              : 'Ringing…',
                        canInvite:
                          call.participants.filter((participant) =>
                            ['ringing', 'accepted'].includes(String(participant.status || 'ringing'))
                          ).length < 4
                      }
                    : null
                );
              }
            }
          } catch (error) {
            console.error('Unable to handle call:updated event:', error);
          }
        });

        socket.on('call:participant-updated', (rawPayload: unknown) => {
          try {
            const payload = toRecord(rawPayload);
            const callId = String(payload.call_id || payload.callId || '');
            if (isOlderCallState(callId, payload.state_version ?? payload.stateVersion)) return;
            const callStatus = String(payload.call_status || payload.callStatus || '').toLowerCase();
            const activeSession = activeCallRef.current;
            if (!activeSession || callId !== activeSession.call.callId) return;

            const currentCall = activeSession.call;
            const rawParticipants = Array.isArray(payload.participants) ? payload.participants : null;
            const nextParticipants = rawParticipants
              ? enrichCallRecord({ ...currentCall, participants: rawParticipants }).participants
              : currentCall.participants;

            if (rawParticipants && activeConversationIdRef.current === currentCall.conversationId) {
              setCallHistory((prev) =>
                prev.map((item) =>
                  item.callId === callId
                    ? {
                        ...item,
                        status: callStatus || item.status,
                        participants: nextParticipants
                      }
                    : item
                )
              );
            }

            const selfParticipant = nextParticipants.find(
              (participant) => participant.firebaseUid === firebaseUser.uid
            );
            const otherParticipants = nextParticipants.filter(
              (participant) => participant.firebaseUid !== firebaseUser.uid
            );
            const otherAcceptedCount = otherParticipants.filter(
              (participant) => participant.status === 'accepted'
            ).length;
            const otherRingingCount = otherParticipants.filter(
              (participant) => participant.status === 'ringing'
            ).length;

            const directPeerDropped =
              !isMultiPartyCall(currentCall) &&
              otherParticipants.length > 0 &&
              otherParticipants.every((participant) =>
                ['left', 'declined', 'missed', 'ended'].includes(String(participant.status || ''))
              );
            const groupLeftAlone =
              isMultiPartyCall(currentCall) &&
              (callStatus === 'accepted' || currentCall.status === 'accepted') &&
              otherAcceptedCount === 0 &&
              otherRingingCount === 0;
            const selfRemoved =
              selfParticipant &&
              ['left', 'declined', 'missed', 'ended'].includes(
                String(selfParticipant.status || '')
              );
            const groupHasRingingParticipants = isMultiPartyCall(currentCall) && otherRingingCount > 0;
            const callIsTerminal = ['ended', 'missed', 'declined'].includes(callStatus);

            if (
              (callIsTerminal && !groupHasRingingParticipants) ||
              selfRemoved ||
              directPeerDropped ||
              groupLeftAlone
            ) {
              setActiveCall(null);
              if (activeConversationIdRef.current === currentCall.conversationId) {
                void fetchConversationThread(currentCall.conversationId);
              }
              return;
            }

            setActiveCall((prev) => {
              if (!prev || prev.call.callId !== callId) return prev;
              const isConnected = isCallStatusConnected(callStatus);
              const activeParticipantCount = nextParticipants.filter((participant) =>
                ['ringing', 'accepted'].includes(String(participant.status || 'ringing'))
              ).length;
              return {
                ...prev,
                call: {
                  ...prev.call,
                  status: isConnected ? callStatus : prev.call.status,
                  participants: nextParticipants
                },
                startedAtMs: isConnected ? prev.startedAtMs || Date.now() : prev.startedAtMs,
                statusText: callStatus === 'active'
                  ? 'Connected'
                  : isConnected
                    ? 'Connecting…'
                  : prev.statusText,
                canInvite: activeParticipantCount < 4
              };
            });
          } catch (error) {
            console.error('Unable to process participant update:', error);
          }
        });

        socket.on('call:leave', (rawPayload: unknown) => {
          try {
            const payload = toRecord(rawPayload);
            const callId = String(payload.callId || payload.call_id || '');
            const leaverUid = String(payload.firebaseUid || payload.firebase_uid || '');
            const currentCall = activeCallRef.current?.call;
            if (!currentCall || currentCall.callId !== callId || !leaverUid) return;

            if (!isMultiPartyCall(currentCall)) {
              setActiveCall(null);
              if (activeConversationIdRef.current === currentCall.conversationId) {
                void fetchConversationThread(currentCall.conversationId);
              }
              return;
            }

            const updatedParticipants = currentCall.participants.map((participant) =>
              participant.firebaseUid === leaverUid ? { ...participant, status: 'left' } : participant
            );
            const remainingOthers = updatedParticipants.filter(
              (participant) =>
                participant.firebaseUid !== firebaseUser.uid && participant.status === 'accepted'
            ).length;
            const anyRinging = updatedParticipants.some(
              (participant) => participant.status === 'ringing'
            );

            if (
              currentCall.status === 'accepted'
                ? remainingOthers === 0
                : remainingOthers === 0 && !anyRinging
            ) {
              setActiveCall(null);
              if (activeConversationIdRef.current === currentCall.conversationId) {
                void fetchConversationThread(currentCall.conversationId);
              }
              return;
            }

            setActiveCall((prev) =>
              prev && prev.call.callId === callId
                ? {
                    ...prev,
                    call: { ...prev.call, participants: updatedParticipants }
                  }
                : prev
            );
          } catch (error) {
            console.error('Unable to handle call:leave event:', error);
          }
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
      cleanupCallState();
    };
  }, [
    authReady,
    cleanupCallState,
    enrichCallRecord,
    fetchConversationThread,
    firebaseUser,
    joinCallRoomSocket,
    markCallHistoryRead,
    markConversationRead,
    reconcileActiveCalls,
    refreshConversations,
    selectConversation,
    setIncomingCall,
    setActiveCall,
    setMessagesUnreadCount,
    stopRingback,
    startRingtone,
    stopRingtone,
    isOlderCallState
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

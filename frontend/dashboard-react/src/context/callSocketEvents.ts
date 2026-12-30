import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { messageCallsApi } from '../services/messageCalls';
import type { SocketIoClient } from '../vite-env';
import type { Conversation } from '../types/dashboard';
import type { ActiveCallSession, NormalizedCallRecord } from './messagesCallShared';

interface CallSocketCallbacks {
  cleanupCallState: () => void;
  enrichCallRecord: (input: unknown) => NormalizedCallRecord;
  isOlderCallState: (callId: string, stateVersion: unknown) => boolean;
  recordCallStateVersion: (call: NormalizedCallRecord) => void;
  fetchConversationThread: (conversationId: string) => Promise<void>;
  markCallHistoryRead: (conversationId: string) => Promise<void>;
  refreshConversations: (options?: { selectLatest?: boolean; silent?: boolean }) => Promise<Conversation[]>;
  setActiveCall: (next: SetStateAction<ActiveCallSession | null>) => void;
  setIncomingCall: (next: SetStateAction<NormalizedCallRecord | null>) => void;
}

interface CallSocketEventOptions {
  socket: SocketIoClient;
  authenticatedUid: string;
  callbacksRef: MutableRefObject<CallSocketCallbacks>;
  activeCallRef: MutableRefObject<ActiveCallSession | null>;
  incomingCallRef: MutableRefObject<NormalizedCallRecord | null>;
  acceptingCallRef: MutableRefObject<boolean>;
  acceptedCallIdsRef: MutableRefObject<Set<string>>;
  startingCallRef: MutableRefObject<{
    callType: 'audio' | 'video';
    conversationName: string;
    profileImage?: string;
    initials?: string;
    isGroup?: boolean;
    participants?: Array<{ firebaseUid: string; name: string; initials: string; profileImage?: string }>;
  } | null>;
  activeConversationIdRef: MutableRefObject<string | null>;
  activeViewRef: MutableRefObject<string>;
  setCallError: Dispatch<SetStateAction<string>>;
  setCallHistory: Dispatch<SetStateAction<NormalizedCallRecord[]>>;
}

type UnknownRecord = Record<string, unknown>;

function toRecord(value: unknown): UnknownRecord {
  return value && typeof value === 'object' ? (value as UnknownRecord) : {};
}

function isMultiPartyCall(call?: NormalizedCallRecord | null): boolean {
  return Boolean(call && (
    String(call.conversationType || '').toLowerCase() === 'group' ||
    (call.participants?.length || 0) > 2
  ));
}

function isCallStatusConnected(status: string): boolean {
  return status === 'accepted' || status === 'active';
}

function isTerminalStatus(status?: string | null): boolean {
  return ['ended', 'missed', 'declined', 'left'].includes(String(status || '').toLowerCase());
}

function countActiveSlots(participants: NormalizedCallRecord['participants']): number {
  return participants.filter((participant) =>
    ['ringing', 'accepted'].includes(String(participant.status || 'ringing').toLowerCase())
  ).length;
}

function isIncomingCallRinging(
  call: NormalizedCallRecord | null | undefined,
  firebaseUid: string
): boolean {
  if (!call || !['ringing', 'accepted'].includes(call.status)) return false;
  return Boolean(call.participants.some(
    (participant) => participant.firebaseUid === firebaseUid && participant.status === 'ringing'
  ));
}

function mergeCallSnapshot(
  previous: NormalizedCallRecord,
  incoming: NormalizedCallRecord
): NormalizedCallRecord {
  return {
    ...previous,
    ...incoming,
    projectId: incoming.projectId || previous.projectId || null,
    conversationName: incoming.conversationName || previous.conversationName,
    conversationType: incoming.conversationType || previous.conversationType,
    initiatorAvatar: incoming.initiatorAvatar || previous.initiatorAvatar,
    calleeAvatar: incoming.calleeAvatar || previous.calleeAvatar,
    participants: incoming.participants.length ? incoming.participants : previous.participants
  };
}

function refreshConversationCallState(
  callbacksRef: MutableRefObject<CallSocketCallbacks>,
  activeViewRef: MutableRefObject<string>,
  activeConversationIdRef: MutableRefObject<string | null>,
  conversationId: string,
  includeThread = false
) {
  if (!conversationId) return;
  const refreshCallState =
    activeViewRef.current === 'Messages' && activeConversationIdRef.current === conversationId
      ? callbacksRef.current.markCallHistoryRead(conversationId).then(() =>
          callbacksRef.current.refreshConversations({ silent: true })
        )
      : callbacksRef.current.refreshConversations({ silent: true });
  refreshCallState.catch((error) => {
    console.error('Unable to refresh unread call counts.', error);
  });
  if (includeThread && activeConversationIdRef.current === conversationId) {
    void callbacksRef.current.fetchConversationThread(conversationId);
  }
}

export function registerCallSocketEvents({
  socket,
  authenticatedUid,
  callbacksRef,
  activeCallRef,
  incomingCallRef,
  acceptingCallRef,
  acceptedCallIdsRef,
  startingCallRef,
  activeConversationIdRef,
  activeViewRef,
  setCallError,
  setCallHistory
}: CallSocketEventOptions): void {
  const clearActiveCallSession = (conversationId?: string, includeThread = true) => {
    callbacksRef.current.cleanupCallState();
    setCallError('');
    callbacksRef.current.setActiveCall(null);
    if (conversationId) {
      refreshConversationCallState(
        callbacksRef,
        activeViewRef,
        activeConversationIdRef,
        conversationId,
        includeThread
      );
    }
  };

  socket.on('call:invite', (rawPayload: unknown) => {
    const payload = toRecord(rawPayload);
    const callInput = toRecord(payload.call || payload);
    if (!callInput.call_id && typeof payload.roomName === 'string') {
      callInput.call_id = payload.roomName;
    }
    const call = callbacksRef.current.enrichCallRecord(callInput);
    if (!call.callId || call.initiatorUid === authenticatedUid) return;
    if (callbacksRef.current.isOlderCallState(call.callId, call.stateVersion ?? payload.state_version)) return;
    if (!isIncomingCallRinging(call, authenticatedUid)) return;
    callbacksRef.current.recordCallStateVersion(call);

    const existingCall = activeCallRef.current?.call;
    const existingIncoming = incomingCallRef.current;
    // Never reopen the incoming modal or send busy/decline for a call we are already accepting or in.
    if (
      existingCall?.callId === call.callId ||
      acceptingCallRef.current ||
      acceptedCallIdsRef.current.has(call.callId)
    ) {
      return;
    }
    if (
      (existingCall && existingCall.callId !== call.callId) ||
      (existingIncoming && existingIncoming.callId !== call.callId) ||
      startingCallRef.current
    ) {
      socket.emit('call:busy', { callId: call.callId });
      void messageCallsApi.decline(call.conversationId, call.callId).catch(() => {});
      return;
    }

    const self = call.participants.find((participant) => participant.firebaseUid === authenticatedUid);
    if (!self || self.status !== 'ringing') return;
    incomingCallRef.current = call;
    callbacksRef.current.setIncomingCall(call);
  });

  socket.on('call:accept', (rawPayload: unknown) => {
    const payload = toRecord(rawPayload);
    const call = callbacksRef.current.enrichCallRecord(payload.call || payload);
    const callId = call.callId || String(payload.roomName || payload.callId || '');
    if (!callId || callbacksRef.current.isOlderCallState(callId, call.stateVersion ?? payload.state_version)) return;
    if (activeCallRef.current?.call.callId !== callId) return;
    callbacksRef.current.recordCallStateVersion({ ...call, callId });

    callbacksRef.current.setActiveCall((previous) => {
      if (!previous || previous.call.callId !== callId) return previous;
      const merged = mergeCallSnapshot(previous.call, { ...call, status: 'accepted' });
      const activeCount = countActiveSlots(merged.participants);
      return {
        ...previous,
        call: merged,
        startedAtMs: previous.startedAtMs || (
          merged.answeredAt ? Date.parse(merged.answeredAt) : Date.now()
        ),
        statusText: previous.statusText === 'Connected' ? 'Connected' : 'Connecting…',
        canInvite: activeCount < 4
      };
    });
  });

  socket.on('call:busy', (rawPayload: unknown) => {
    const payload = toRecord(rawPayload);
    const callId = String(payload.callId || payload.roomName || '');
    if (activeCallRef.current?.call.callId === callId) {
      setCallError('A participant is busy and declined the call.');
    }
  });

  const handleTerminalCallSignal = (event: 'call:decline' | 'call:cancel' | 'call:end') =>
    (rawPayload: unknown) => {
      const payload = toRecord(rawPayload);
      const call = callbacksRef.current.enrichCallRecord(payload.call || payload);
      const callId = call.callId || String(payload.callId || payload.roomName || '');
      if (!callId || callbacksRef.current.isOlderCallState(callId, call.stateVersion ?? payload.state_version)) return;
      callbacksRef.current.recordCallStateVersion({ ...call, callId });

      if (incomingCallRef.current?.callId === callId) {
        incomingCallRef.current = null;
        callbacksRef.current.cleanupCallState();
        callbacksRef.current.setIncomingCall(null);
      }
      const activeSession = activeCallRef.current;
      if (activeSession?.call.callId === callId) {
        const groupParticipantDeclined =
          event === 'call:decline' &&
          isMultiPartyCall(activeSession.call) &&
          call.status !== 'declined' &&
          call.status !== 'ended' &&
          call.status !== 'missed';
        if (!groupParticipantDeclined) {
          clearActiveCallSession(call.conversationId || activeSession.call.conversationId, true);
        } else {
          callbacksRef.current.setActiveCall((previous) => {
            if (!previous || previous.call.callId !== callId) return previous;
            const merged = mergeCallSnapshot(previous.call, call);
            return {
              ...previous,
              call: merged,
              canInvite: countActiveSlots(merged.participants) < 4
            };
          });
        }
      }
    };

  socket.on('call:decline', handleTerminalCallSignal('call:decline'));
  socket.on('call:cancel', handleTerminalCallSignal('call:cancel'));
  socket.on('call:end', handleTerminalCallSignal('call:end'));

  socket.on('call:updated', (rawPayload: unknown) => {
    try {
      const payload = toRecord(rawPayload);
      const call = callbacksRef.current.enrichCallRecord(payload.call || payload);
      if (!call.callId || callbacksRef.current.isOlderCallState(call.callId, call.stateVersion ?? payload.state_version)) return;
      callbacksRef.current.recordCallStateVersion(call);

      if (['declined', 'missed', 'ended'].includes(call.status)) {
        refreshConversationCallState(
          callbacksRef,
          activeViewRef,
          activeConversationIdRef,
          call.conversationId,
          false
        );
      }

      const receivingParticipant = call.participants.find(
        (participant) => participant.firebaseUid === authenticatedUid
      );
      if (activeConversationIdRef.current === call.conversationId) {
        setCallHistory((previous) => {
          const index = previous.findIndex((record) => record.callId === call.callId);
          if (index < 0) return [call, ...previous];
          const next = [...previous];
          next[index] = call;
          return next;
        });
      }

      const userIsRinging = isIncomingCallRinging(call, authenticatedUid);
      const alreadyAnsweredOrAccepting =
        acceptingCallRef.current || acceptedCallIdsRef.current.has(call.callId);
      if (
        userIsRinging && call.initiatorUid !== authenticatedUid &&
        !activeCallRef.current && !startingCallRef.current &&
        !alreadyAnsweredOrAccepting
      ) {
        incomingCallRef.current = call;
        callbacksRef.current.setIncomingCall(call);
      } else if (incomingCallRef.current?.callId === call.callId && (!userIsRinging || alreadyAnsweredOrAccepting)) {
        incomingCallRef.current = null;
        callbacksRef.current.cleanupCallState();
        callbacksRef.current.setIncomingCall(null);
      }

      if (activeCallRef.current?.call.callId !== call.callId) return;
      const selfEnded = receivingParticipant && isTerminalStatus(receivingParticipant.status);
      const otherParticipants = call.participants.filter(
        (participant) => participant.firebaseUid !== authenticatedUid
      );
      const otherAcceptedCount = otherParticipants.filter(
        (participant) => participant.status === 'accepted'
      ).length;
      const otherRingingCount = otherParticipants.filter(
        (participant) => participant.status === 'ringing'
      ).length;
      const isGroup = isMultiPartyCall(call);
      const directPeerDropped = !isGroup && otherParticipants.length > 0 &&
        otherParticipants.every((participant) => isTerminalStatus(participant.status));
      const groupLeftAlone = isGroup &&
        isCallStatusConnected(call.status) &&
        otherAcceptedCount === 0 &&
        otherRingingCount === 0;
      if (['ended', 'missed', 'declined'].includes(call.status) || selfEnded || directPeerDropped || groupLeftAlone) {
        clearActiveCallSession(call.conversationId, true);
        return;
      }
      callbacksRef.current.setActiveCall((previous) => {
        if (!previous || previous.call.callId !== call.callId) return previous;
        const merged = mergeCallSnapshot(previous.call, call);
        const isConnected = isCallStatusConnected(merged.status);
        return {
          ...previous,
          call: merged,
          startedAtMs: previous.startedAtMs || (
            isConnected
              ? (merged.answeredAt ? Date.parse(merged.answeredAt) : Date.now())
              : null
          ),
          statusText: merged.status === 'active'
            ? 'Connected'
            : isConnected
              ? (previous.statusText === 'Connected' ? 'Connected' : 'Connecting…')
              : 'Ringing…',
          canInvite: countActiveSlots(merged.participants) < 4
        };
      });
    } catch (error) {
      console.error('Unable to handle call:updated event:', error);
    }
  });

  socket.on('call:participant-updated', (rawPayload: unknown) => {
    try {
      const payload = toRecord(rawPayload);
      const callId = String(payload.call_id || payload.callId || '');
      const stateVersion = payload.state_version ?? payload.stateVersion;
      if (!callId || callbacksRef.current.isOlderCallState(callId, stateVersion)) return;
      const callStatus = String(payload.call_status || payload.callStatus || '').toLowerCase();
      const activeSession = activeCallRef.current;
      if (!activeSession || callId !== activeSession.call.callId) return;

      const currentCall = activeSession.call;
      const rawParticipants = Array.isArray(payload.participants) ? payload.participants : null;
      const nextParticipants = rawParticipants
        ? callbacksRef.current.enrichCallRecord({ ...currentCall, participants: rawParticipants }).participants
        : currentCall.participants;
      callbacksRef.current.recordCallStateVersion({
        ...currentCall,
        callId,
        status: callStatus || currentCall.status,
        stateVersion: stateVersion !== undefined && stateVersion !== null ? Number(stateVersion) : currentCall.stateVersion
      });
      if (rawParticipants && activeConversationIdRef.current === currentCall.conversationId) {
        setCallHistory((previous) => previous.map((record) => record.callId === callId
          ? { ...record, status: callStatus || record.status, participants: nextParticipants }
          : record
        ));
      }

      const selfParticipant = nextParticipants.find((participant) => participant.firebaseUid === authenticatedUid);
      const otherParticipants = nextParticipants.filter((participant) => participant.firebaseUid !== authenticatedUid);
      const otherAcceptedCount = otherParticipants.filter((participant) => participant.status === 'accepted').length;
      const otherRingingCount = otherParticipants.filter((participant) => participant.status === 'ringing').length;
      const isGroup = isMultiPartyCall({ ...currentCall, participants: nextParticipants });
      const directPeerDropped = !isGroup && otherParticipants.length > 0 &&
        otherParticipants.every((participant) => isTerminalStatus(participant.status));
      const groupLeftAlone = isGroup &&
        (callStatus === 'accepted' || currentCall.status === 'accepted') &&
        otherAcceptedCount === 0 && otherRingingCount === 0;
      const selfRemoved = selfParticipant && isTerminalStatus(selfParticipant.status);
      const groupHasRingingParticipants = isGroup && otherRingingCount > 0;
      const callIsTerminal = ['ended', 'missed', 'declined'].includes(callStatus);

      if ((callIsTerminal && !groupHasRingingParticipants) || selfRemoved || directPeerDropped || groupLeftAlone) {
        clearActiveCallSession(currentCall.conversationId, true);
        return;
      }

      callbacksRef.current.setActiveCall((previous) => {
        if (!previous || previous.call.callId !== callId) return previous;
        const isConnected = isCallStatusConnected(callStatus);
        const activeCount = countActiveSlots(nextParticipants);
        return {
          ...previous,
          call: {
            ...previous.call,
            status: isConnected ? callStatus : previous.call.status,
            participants: nextParticipants
          },
          startedAtMs: isConnected ? previous.startedAtMs || Date.now() : previous.startedAtMs,
          statusText: callStatus === 'active'
            ? 'Connected'
            : isConnected
              ? (previous.statusText === 'Connected' ? 'Connected' : 'Connecting…')
              : previous.statusText,
          canInvite: activeCount < 4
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
        clearActiveCallSession(currentCall.conversationId, true);
        return;
      }

      const updatedParticipants = currentCall.participants.map((participant) =>
        participant.firebaseUid === leaverUid ? { ...participant, status: 'left' } : participant
      );
      const remainingOthers = updatedParticipants.filter((participant) =>
        participant.firebaseUid !== authenticatedUid && participant.status === 'accepted'
      ).length;
      const anyRinging = updatedParticipants.some((participant) => participant.status === 'ringing');
      if (currentCall.status === 'accepted' ? remainingOthers === 0 && !anyRinging : remainingOthers === 0 && !anyRinging) {
        clearActiveCallSession(currentCall.conversationId, true);
        return;
      }
      callbacksRef.current.setActiveCall((previous) => previous && previous.call.callId === callId
        ? {
            ...previous,
            call: { ...previous.call, participants: updatedParticipants },
            canInvite: countActiveSlots(updatedParticipants) < 4
          }
        : previous
      );
    } catch (error) {
      console.error('Unable to handle call:leave event:', error);
    }
  });
}
import { useCallback, useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { ApiError, api } from '../services/api';
import { messageCallsApi } from '../services/messageCalls';
import type { Conversation } from '../types/dashboard';
import type { SocketIoClient } from '../vite-env';
import { getAvatarSource, getUserInitials } from './DashboardContext';
import type {
  ActiveCallSession,
  MessagesCallContextValue,
  NormalizedCallRecord
} from './messagesCallShared';

type UnknownRecord = Record<string, unknown>;

function toRecord(value: unknown): UnknownRecord {
  return value && typeof value === 'object' ? (value as UnknownRecord) : {};
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isInactiveCallError(error: unknown): boolean {
  return error instanceof ApiError &&
    ['CALL_NOT_ACTIVE', 'CALL_NOT_FOUND', 'CALL_INVITE_NOT_FOUND'].includes(error.code || '');
}

function isMissingCallParticipantError(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'CALL_PARTICIPANT_NOT_FOUND';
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

function isIncomingCallRinging(call: NormalizedCallRecord | null | undefined, uid: string): boolean {
  if (!call || call.status !== 'ringing' || !call.ringExpiresAt) return false;
  const expiresAt = Date.parse(call.ringExpiresAt);
  return Number.isFinite(expiresAt) && Date.now() < expiresAt &&
    Boolean(call.participants.some((participant) => participant.firebaseUid === uid && participant.status === 'ringing'));
}

export interface CallWorkflowDependencies {
  currentUid: string;
  activeConversation: Conversation | null;
  conversationsRef: MutableRefObject<Conversation[]>;
  activeConversationIdRef: MutableRefObject<string | null>;
  activeCallRef: MutableRefObject<ActiveCallSession | null>;
  incomingCallRef: MutableRefObject<NormalizedCallRecord | null>;
  startingCallRef: MutableRefObject<MessagesCallContextValue['startingCall']>;
  startCallSeqRef: MutableRefObject<number>;
  startCallCancelledRef: MutableRefObject<boolean>;
  acceptingCallRef: MutableRefObject<boolean>;
  joiningCallRef: MutableRefObject<boolean>;
  socketRef: MutableRefObject<SocketIoClient | null>;
  setStartingCall: Dispatch<SetStateAction<MessagesCallContextValue['startingCall']>>;
  setCallError: Dispatch<SetStateAction<string>>;
  setActiveCall: (next: SetStateAction<ActiveCallSession | null>) => void;
  setIncomingCall: (next: SetStateAction<NormalizedCallRecord | null>) => void;
  cleanupCallState: () => void;
  refreshConversations: (options?: { selectLatest?: boolean; silent?: boolean }) => Promise<Conversation[]>;
  selectConversation: (conversationId: string | null) => void;
  fetchConversationThread: (conversationId: string) => Promise<void>;
  enrichCallRecord: (value: unknown) => NormalizedCallRecord;
  recordCallStateVersion: (call: NormalizedCallRecord) => void;
  resolvePersonProfileImage: (uid?: string, existingAvatar?: string, conversationId?: string) => string;
  showDashboardToast: (message: string, type?: 'error' | 'info' | 'success' | 'warning') => void;
}

export function useCallWorkflow(deps: CallWorkflowDependencies) {
  const dependenciesRef = useRef(deps);
  useEffect(() => {
    dependenciesRef.current = deps;
  }, [deps]);

  const waitForConnectedSocket = useCallback((timeoutMs = 8000) => {
    return new Promise<SocketIoClient>((resolve, reject) => {
      const startedAt = Date.now();
      const poll = () => {
        const socket = dependenciesRef.current.socketRef.current;
        if (socket?.connected) {
          resolve(socket);
          return;
        }
        if (Date.now() - startedAt >= timeoutMs) {
          reject(new Error('Call signaling is unavailable.'));
          return;
        }
        window.setTimeout(poll, 120);
      };
      poll();
    });
  }, [dependenciesRef]);

  const joinCallRoomSocket = useCallback(async (callId: string) => {
    const socket = dependenciesRef.current.socketRef.current?.connected
      ? dependenciesRef.current.socketRef.current
      : await waitForConnectedSocket(6000);
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        reject(new Error('Unable to connect to the call. Please try again.'));
      }, 10000);
      socket.emit('call:join', callId, (rawResponse: unknown) => {
        window.clearTimeout(timeout);
        const response = toRecord(rawResponse);
        if (response.success) resolve();
        else reject(new Error(typeof response.message === 'string'
          ? response.message
          : 'Unable to join the call.'));
      });
    });
  }, [dependenciesRef, waitForConnectedSocket]);

  const startCall = useCallback(async (callType: 'audio' | 'video', targetConversation?: Conversation | null) => {
    const conversation = targetConversation || dependenciesRef.current.activeConversation;
    if (!conversation) {
      dependenciesRef.current.setCallError('Select a conversation before starting a call.');
      return;
    }
    if (dependenciesRef.current.activeCallRef.current || dependenciesRef.current.startingCallRef.current || dependenciesRef.current.incomingCallRef.current) return;

    const sequence = dependenciesRef.current.startCallSeqRef.current + 1;
    dependenciesRef.current.startCallSeqRef.current = sequence;
    dependenciesRef.current.startCallCancelledRef.current = false;
    const remoteParticipants = (conversation.participants || [])
      .filter((participant) => participant.firebaseUid && participant.firebaseUid !== dependenciesRef.current.currentUid)
      .map((participant) => {
        const name = participant.name || 'Teammate';
        return {
          firebaseUid: participant.firebaseUid || '',
          name,
          initials: participant.initials || getUserInitials(name),
          profileImage: dependenciesRef.current.resolvePersonProfileImage(
            participant.firebaseUid,
            getAvatarSource(participant),
            conversation.id
          )
        };
      });
    const isGroup = String(conversation.type || '').toLowerCase() === 'group' || remoteParticipants.length > 1;
    const primaryPartner = remoteParticipants[0];

    dependenciesRef.current.setCallError('');
    dependenciesRef.current.setIncomingCall(null);
    dependenciesRef.current.setStartingCall({
      callType,
      conversationName: (!isGroup && primaryPartner?.name) || conversation.name || 'Team call',
      profileImage: !isGroup ? primaryPartner?.profileImage : undefined,
      initials: !isGroup
        ? primaryPartner?.initials || getUserInitials(conversation.name || 'TC')
        : getUserInitials(conversation.name || 'GC'),
      isGroup,
      participants: remoteParticipants.slice(0, 4)
    });

    let createdCall: NormalizedCallRecord | null = null;
    try {
      if (dependenciesRef.current.startCallCancelledRef.current || dependenciesRef.current.startCallSeqRef.current !== sequence) {
        dependenciesRef.current.cleanupCallState();
        dependenciesRef.current.setStartingCall(null);
        return;
      }

      let targetConversationId = conversation.id;
      let response: UnknownRecord | null = null;
      try {
        response = await messageCallsApi.start(targetConversationId, callType) as UnknownRecord;
      } catch (error: unknown) {
        const apiError = error instanceof ApiError ? error : null;
        if (apiError?.status === 409 && apiError.code === 'CALL_ALREADY_ACTIVE') {
          const payload = toRecord(apiError.payload);
          const data = toRecord(payload.data);
          const existingCall = dependenciesRef.current.enrichCallRecord(data.activeCall);
          const self = existingCall.participants.find((participant) => participant.firebaseUid === dependenciesRef.current.currentUid);
          if (existingCall.callId && self?.status === 'accepted') {
            dependenciesRef.current.recordCallStateVersion(existingCall);
            const session: ActiveCallSession = {
              call: existingCall,
              isOutgoing: existingCall.initiatorUid === dependenciesRef.current.currentUid,
              startedAtMs: existingCall.answeredAt ? Date.parse(existingCall.answeredAt) : Date.now(),
              elapsedSeconds: 0,
              statusText: 'Connecting…',
              canInvite: existingCall.participants.filter((participant) =>
                ['ringing', 'accepted'].includes(participant.status || '')
              ).length < 4
            };
            dependenciesRef.current.setStartingCall(null);
            dependenciesRef.current.setActiveCall(session);
            void joinCallRoomSocket(existingCall.callId).catch((joinError) => {
              console.error('Unable to join existing call after start conflict:', joinError);
            });
            return;
          }
          if (existingCall.callId && existingCall.initiatorUid !== dependenciesRef.current.currentUid &&
              isIncomingCallRinging(existingCall, dependenciesRef.current.currentUid)) {
            dependenciesRef.current.recordCallStateVersion(existingCall);
            dependenciesRef.current.incomingCallRef.current = existingCall;
            dependenciesRef.current.setStartingCall(null);
            dependenciesRef.current.setIncomingCall(existingCall);
            return;
          }
        }

        if (apiError?.status === 404 && ['direct', 'dm'].includes(String(conversation.type || '').toLowerCase())) {
          const partner = (conversation.participants || []).find((person) => person.firebaseUid !== dependenciesRef.current.currentUid);
          if (!partner?.firebaseUid) throw error;
          const recreated = await api.post('/messages/conversations', {
            type: 'direct',
            projectId: conversation.projectId || null,
            memberFirebaseUids: [partner.firebaseUid]
          });
          const nextConversation = toRecord(recreated?.data?.conversation);
          const nextId = nextConversation.conversation_id || nextConversation.id;
          if (!nextId) throw error;
          targetConversationId = String(nextId);
          response = await messageCallsApi.start(targetConversationId, callType) as UnknownRecord;
          await dependenciesRef.current.refreshConversations();
          dependenciesRef.current.selectConversation(targetConversationId);
        } else {
          throw error;
        }
      }

      const data = toRecord(response?.data);
      if (data.existingCall) {
        const existingCall = dependenciesRef.current.enrichCallRecord(data.activeCall);
        const self = existingCall.participants.find(
          (participant) => participant.firebaseUid === dependenciesRef.current.currentUid
        );
        dependenciesRef.current.setStartingCall(null);
        if (existingCall.callId && self?.status === 'accepted') {
          dependenciesRef.current.recordCallStateVersion(existingCall);
          const isRinging = existingCall.status === 'ringing';
          dependenciesRef.current.setActiveCall({
            call: existingCall,
            isOutgoing: existingCall.initiatorUid === dependenciesRef.current.currentUid,
            startedAtMs: isRinging
              ? null
              : existingCall.answeredAt
                ? Date.parse(existingCall.answeredAt)
                : Date.now(),
            elapsedSeconds: 0,
            statusText: isRinging ? 'Ringing…' : 'Connecting…',
            canInvite: existingCall.participants.filter((participant) =>
              ['ringing', 'accepted'].includes(participant.status || '')
            ).length < 4
          });
          if (!isRinging) {
            void joinCallRoomSocket(existingCall.callId).catch((joinError) => {
              console.error('Unable to join existing call after start conflict:', joinError);
            });
          }
          return;
        }
        if (
          existingCall.callId &&
          existingCall.initiatorUid !== dependenciesRef.current.currentUid &&
          isIncomingCallRinging(existingCall, dependenciesRef.current.currentUid)
        ) {
          dependenciesRef.current.recordCallStateVersion(existingCall);
          dependenciesRef.current.incomingCallRef.current = existingCall;
          dependenciesRef.current.setIncomingCall(existingCall);
          return;
        }
        dependenciesRef.current.setCallError('A call is already active in this conversation.');
        return;
      }
      createdCall = dependenciesRef.current.enrichCallRecord(data.call || response?.call || {});
      if (!createdCall.conversationType && conversation.type) {
        createdCall.conversationType = String(conversation.type).toLowerCase();
      }
      if (!createdCall.conversationName && (conversation.name || conversation.title)) {
        createdCall.conversationName = String(conversation.name || conversation.title);
      }

      if (dependenciesRef.current.startCallCancelledRef.current || dependenciesRef.current.startCallSeqRef.current !== sequence) {
        dependenciesRef.current.cleanupCallState();
        dependenciesRef.current.setStartingCall(null);
        if (createdCall.callId) {
          await messageCallsApi.end(createdCall.conversationId, createdCall.callId).catch(() => {});
        }
        return;
      }

      dependenciesRef.current.setStartingCall(null);
      dependenciesRef.current.setActiveCall({
        call: createdCall,
        isOutgoing: true,
        startedAtMs: null,
        elapsedSeconds: 0,
        statusText: 'Ringing…',
        canInvite: createdCall.participants.length < 4
      });
      try {
        await joinCallRoomSocket(createdCall.callId);
      } catch (error) {
        console.error('Call started, but call-room signaling could not connect:', error);
      }
      const activeSession = dependenciesRef.current.activeCallRef.current as ActiveCallSession | null;
      if (activeSession?.call.callId !== createdCall.callId) return;
      dependenciesRef.current.setActiveCall((previous) => {
        if (!previous || previous.call.callId !== createdCall?.callId) return previous;
        return {
          ...previous,
          call: {
            ...createdCall,
            ...previous.call,
            status: isCallStatusConnected(previous.call.status) ? previous.call.status : createdCall.status,
            participants: previous.call.participants
          }
        };
      });
    } catch (error: unknown) {
      const wasCancelled = dependenciesRef.current.startCallCancelledRef.current || dependenciesRef.current.startCallSeqRef.current !== sequence;
      dependenciesRef.current.setStartingCall(null);
      if (createdCall?.callId && !wasCancelled) {
        const activeSession = dependenciesRef.current.activeCallRef.current as ActiveCallSession | null;
        if (activeSession?.call.callId !== createdCall.callId) {
          dependenciesRef.current.setActiveCall({
            call: createdCall,
            isOutgoing: true,
            startedAtMs: null,
            elapsedSeconds: 0,
            statusText: 'Ringing…',
            canInvite: createdCall.participants.length < 4
          });
        }
        console.error('Call was created, but local setup did not complete:', error);
        return;
      }
      dependenciesRef.current.cleanupCallState();
      dependenciesRef.current.setActiveCall(null);
      if (!wasCancelled) dependenciesRef.current.setCallError(getErrorMessage(error, 'Unable to start the call.'));
    }
  }, [dependenciesRef, joinCallRoomSocket]);

  const acceptIncomingCall = useCallback(async () => {
    const incoming = dependenciesRef.current.incomingCallRef.current;
    if (!incoming || dependenciesRef.current.acceptingCallRef.current) return;
    if (!isIncomingCallRinging(incoming, dependenciesRef.current.currentUid)) {
      dependenciesRef.current.incomingCallRef.current = null;
      dependenciesRef.current.setIncomingCall(null);
      dependenciesRef.current.cleanupCallState();
      return;
    }
    dependenciesRef.current.acceptingCallRef.current = true;
    dependenciesRef.current.incomingCallRef.current = null;
    dependenciesRef.current.setIncomingCall(null);
    dependenciesRef.current.cleanupCallState();
    dependenciesRef.current.setCallError('');
    let acceptedCallId: string | null = null;
    try {
      const response = await messageCallsApi.accept(incoming.conversationId, incoming.callId);
      acceptedCallId = incoming.callId;
      const responseCall = toRecord(response?.data?.call);
      const call = dependenciesRef.current.enrichCallRecord({
        ...incoming,
        ...responseCall,
        conversation_type: responseCall.conversation_type || incoming.conversationType || undefined,
        status: 'accepted',
        participants: responseCall.participants || response?.data?.participants || incoming.participants
      });
      dependenciesRef.current.setIncomingCall(null);
      dependenciesRef.current.setActiveCall({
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
    } catch (error: unknown) {
      if (acceptedCallId !== null) {
        console.error('Call was accepted, but local setup did not complete:', error);
        return;
      }
      dependenciesRef.current.cleanupCallState();
      dependenciesRef.current.setIncomingCall(null);
      dependenciesRef.current.setActiveCall(null);
      try {
        await messageCallsApi.leave(incoming.callId);
      } catch (leaveError) {
        if (acceptedCallId === null && isMissingCallParticipantError(leaveError)) {
          await messageCallsApi.decline(incoming.conversationId, incoming.callId).catch((cleanupError) => {
            console.error('Unable to release call invitation after accepting failed:', {
              callId: incoming.callId,
              cleanupError
            });
          });
        } else {
          console.error('Unable to leave the call after call acceptance failed:', {
            callId: incoming.callId,
            leaveError
          });
        }
      }
      dependenciesRef.current.setCallError(getErrorMessage(error, 'Unable to answer the call.'));
    } finally {
      dependenciesRef.current.acceptingCallRef.current = false;
    }
  }, [dependenciesRef, joinCallRoomSocket]);

  const declineIncomingCall = useCallback(async () => {
    const incoming = dependenciesRef.current.incomingCallRef.current;
    if (!incoming) return;
    dependenciesRef.current.incomingCallRef.current = null;
    dependenciesRef.current.cleanupCallState();
    dependenciesRef.current.setActiveCall(null);
    dependenciesRef.current.setIncomingCall(null);
    try {
      await messageCallsApi.decline(incoming.conversationId, incoming.callId);
    } catch (error: unknown) {
      if (isInactiveCallError(error)) return;
      dependenciesRef.current.showDashboardToast(getErrorMessage(error, 'Unable to tell other participants you declined.'), 'error');
    }
  }, [dependenciesRef]);

  const joinOngoingCall = useCallback(async (targetCall: NormalizedCallRecord) => {
    if (dependenciesRef.current.activeCallRef.current || dependenciesRef.current.joiningCallRef.current) return;
    const conversationType = String(
      targetCall.conversationType ||
      dependenciesRef.current.conversationsRef.current.find((conversation) => conversation.id === targetCall.conversationId)?.type || ''
    ).toLowerCase();
    if (conversationType !== 'group') {
      dependenciesRef.current.setCallError('Joining an ongoing call is only available in group conversations.');
      return;
    }
    dependenciesRef.current.joiningCallRef.current = true;
    dependenciesRef.current.cleanupCallState();
    dependenciesRef.current.setCallError('');
    let joinedCallId: string | null = null;
    try {
      const response = await messageCallsApi.join(targetCall.conversationId, targetCall.callId);
      joinedCallId = targetCall.callId;
      const responseCall = toRecord(response?.data?.call);
      const call = dependenciesRef.current.enrichCallRecord({
        ...targetCall,
        ...responseCall,
        conversation_type: responseCall.conversation_type || targetCall.conversationType || 'group',
        participants: response?.data?.participants || responseCall.participants || targetCall.participants
      });
      dependenciesRef.current.setIncomingCall(null);
      dependenciesRef.current.setActiveCall({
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
    } catch (error: unknown) {
      if (joinedCallId !== null) {
        console.error('Call was joined, but local setup did not complete:', error);
        return;
      }
      dependenciesRef.current.cleanupCallState();
      dependenciesRef.current.setActiveCall(null);
      if (dependenciesRef.current.activeConversationIdRef.current === targetCall.conversationId) {
        void dependenciesRef.current.fetchConversationThread(targetCall.conversationId);
      }
      dependenciesRef.current.setCallError(getErrorMessage(error, 'Unable to join the call.'));
    } finally {
      dependenciesRef.current.joiningCallRef.current = false;
    }
  }, [dependenciesRef, joinCallRoomSocket]);

  const hangUpCall = useCallback(async () => {
    const current = dependenciesRef.current.activeCallRef.current;
    if (!current) {
      dependenciesRef.current.startCallCancelledRef.current = true;
      dependenciesRef.current.startCallSeqRef.current += 1;
      dependenciesRef.current.cleanupCallState();
      dependenciesRef.current.setStartingCall(null);
      return;
    }
    const { call } = current;
    dependenciesRef.current.cleanupCallState();
    dependenciesRef.current.setActiveCall(null);
    dependenciesRef.current.setStartingCall(null);
    try {
      const otherAcceptedCount = call.participants.filter((participant) =>
        participant.firebaseUid !== dependenciesRef.current.currentUid &&
        String(participant.status || '').toLowerCase() === 'accepted'
      ).length;
      if (!isMultiPartyCall(call) || call.status === 'ringing' || otherAcceptedCount <= 1) {
        await messageCallsApi.end(call.conversationId, call.callId);
      } else {
        await messageCallsApi.leave(call.callId);
      }
      try {
        dependenciesRef.current.socketRef.current?.emit('call:leave', call.callId);
      } catch (error) {
        console.error('Unable to leave the call signaling room:', error);
      }
      if (dependenciesRef.current.activeConversationIdRef.current === call.conversationId) {
        void dependenciesRef.current.fetchConversationThread(call.conversationId);
      }
    } catch (error: unknown) {
      if (isInactiveCallError(error)) {
        if (dependenciesRef.current.activeConversationIdRef.current === call.conversationId) {
          void dependenciesRef.current.fetchConversationThread(call.conversationId);
        }
        return;
      }
      dependenciesRef.current.showDashboardToast(getErrorMessage(error, 'Could not notify other participants that you left the call.'), 'error');
    }
  }, [dependenciesRef]);

  const inviteToCall = useCallback(async (participantUids: string[]) => {
    const current = dependenciesRef.current.activeCallRef.current;
    if (!current || !participantUids.length) return;
    try {
      const response = await messageCallsApi.invite(current.call.conversationId, current.call.callId, {
        projectId: current.call.projectId || null,
        participantFirebaseUids: participantUids
      });
      const updatedCall = response?.data?.call ? dependenciesRef.current.enrichCallRecord(response.data.call) : null;
      if (updatedCall) {
        dependenciesRef.current.setActiveCall((previous) => previous
          ? { ...previous, call: updatedCall, canInvite: updatedCall.participants.length < 4 }
          : null
        );
      }
      dependenciesRef.current.showDashboardToast('Call invitation sent.', 'success');
    } catch (error: unknown) {
      dependenciesRef.current.showDashboardToast(getErrorMessage(error, 'Unable to invite teammates.'), 'error');
    }
  }, [dependenciesRef]);

  return {
    joinCallRoomSocket,
    startCall,
    acceptIncomingCall,
    declineIncomingCall,
    joinOngoingCall,
    hangUpCall,
    inviteToCall
  };
}
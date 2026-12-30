import React from 'react';
import type { NormalizedCallParticipant } from '../../context/messagesCallShared';
import { StreamCallRoom } from './StreamCallRoom';

interface CallModeRendererProps {
  roomName: string;
  callType: 'audio' | 'video';
  currentUid: string;
  participants: NormalizedCallParticipant[];
  isOutgoing: boolean;
  canInvite: boolean;
  onEndCall: () => Promise<void>;
  onOpenInvite: () => void;
}

export const CallModeRenderer: React.FC<CallModeRendererProps> = ({
  callType,
  roomName,
  currentUid,
  participants,
  onEndCall,
  isOutgoing,
  canInvite,
  onOpenInvite
}) => {
  const memberIds = [
    currentUid,
    ...participants
      .filter((participant) => ['ringing', 'accepted'].includes(String(participant.status || 'ringing')))
      .map((participant) => participant.firebaseUid)
  ].filter(Boolean);

  return (
    <StreamCallRoom
      key={roomName}
      callId={roomName}
      memberIds={memberIds}
      videoEnabled={callType === 'video'}
      isOutgoing={isOutgoing}
      canInvite={canInvite}
      onOpenInvite={onOpenInvite}
      onLeave={onEndCall}
    />
  );
};
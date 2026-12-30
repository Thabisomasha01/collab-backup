import React from 'react';
import type { NormalizedCallParticipant } from '../../context/messagesCallShared';
import { StreamCallRoom, type StreamCallMediaState } from './StreamCallRoom';

interface CallModeRendererProps {
  roomName: string;
  callType: 'audio' | 'video';
  currentUid: string;
  participants: NormalizedCallParticipant[];
  isOutgoing: boolean;
  isRinging?: boolean;
  isGroupCall?: boolean;
  remoteName?: string;
  remoteAvatar?: string;
  remoteInitials?: string;
  groupAvatars?: NormalizedCallParticipant[];
  statusText?: string;
  canInvite: boolean;
  onEndCall: () => Promise<void>;
  onOpenInvite: () => void;
  onMediaStateChange?: (state: StreamCallMediaState) => void;
}

export const CallModeRenderer: React.FC<CallModeRendererProps> = ({
  callType,
  roomName,
  currentUid,
  participants,
  onEndCall,
  isOutgoing,
  isRinging = false,
  isGroupCall = false,
  remoteName = '',
  remoteAvatar = '',
  remoteInitials = 'TM',
  groupAvatars = [],
  statusText = '',
  canInvite,
  onOpenInvite,
  onMediaStateChange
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
      currentUid={currentUid}
      participants={participants}
      memberIds={memberIds}
      videoEnabled={callType === 'video'}
      isOutgoing={isOutgoing}
      isRinging={isRinging}
      isGroupCall={isGroupCall}
      remoteName={remoteName}
      remoteAvatar={remoteAvatar}
      remoteInitials={remoteInitials}
      groupAvatars={groupAvatars}
      statusText={statusText}
      canInvite={canInvite}
      onOpenInvite={onOpenInvite}
      onLeave={onEndCall}
      onMediaStateChange={onMediaStateChange}
    />
  );
};
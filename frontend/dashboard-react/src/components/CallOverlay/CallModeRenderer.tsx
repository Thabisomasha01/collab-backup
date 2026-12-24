import React from 'react';
import type { CallMediaRoomProps } from './CallMediaRoom';
import { DirectAudioCall } from './DirectAudioCall';
import { DirectVideoCall } from './DirectVideoCall';
import { GroupAudioCall } from './GroupAudioCall';
import { GroupVideoCall } from './GroupVideoCall';

export const CallModeRenderer: React.FC<CallMediaRoomProps> = ({
  callType,
  isGroup,
  ...props
}) => {
  const key = props.roomName;
  if (isGroup) {
    return callType === 'video'
      ? <GroupVideoCall key={key} {...props} />
      : <GroupAudioCall key={key} {...props} />;
  }
  return callType === 'video'
    ? <DirectVideoCall key={key} {...props} />
    : <DirectAudioCall key={key} {...props} />;
};
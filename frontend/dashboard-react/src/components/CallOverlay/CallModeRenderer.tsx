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
  const keyedProps = { ...props, key: props.roomName };
  if (isGroup) {
    return callType === 'video'
      ? <GroupVideoCall {...keyedProps} />
      : <GroupAudioCall {...keyedProps} />;
  }
  return callType === 'video'
    ? <DirectVideoCall {...keyedProps} />
    : <DirectAudioCall {...keyedProps} />;
};
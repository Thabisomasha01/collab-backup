import React from 'react';
import { CallMediaRoom, type CallMediaRoomProps } from './CallMediaRoom';

type DirectAudioCallProps = Omit<CallMediaRoomProps, 'callType' | 'isGroup'>;

export const DirectAudioCall: React.FC<DirectAudioCallProps> = (props) => (
  <CallMediaRoom {...props} callType="audio" isGroup={false} />
);
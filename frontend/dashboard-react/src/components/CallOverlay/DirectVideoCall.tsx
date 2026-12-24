import React from 'react';
import { CallMediaRoom, type CallMediaRoomProps } from './CallMediaRoom';

type DirectVideoCallProps = Omit<CallMediaRoomProps, 'callType' | 'isGroup'>;

export const DirectVideoCall: React.FC<DirectVideoCallProps> = (props) => (
  <CallMediaRoom {...props} callType="video" isGroup={false} />
);
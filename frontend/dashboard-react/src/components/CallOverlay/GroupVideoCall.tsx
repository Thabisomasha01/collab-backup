import React from 'react';
import { CallMediaRoom, type CallMediaRoomProps } from './CallMediaRoom';

type GroupVideoCallProps = Omit<CallMediaRoomProps, 'callType' | 'isGroup'>;

export const GroupVideoCall: React.FC<GroupVideoCallProps> = (props) => (
  <CallMediaRoom {...props} callType="video" isGroup />
);
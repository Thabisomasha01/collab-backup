import React from 'react';
import { CallMediaRoom, type CallMediaRoomProps } from './CallMediaRoom';

type GroupAudioCallProps = Omit<CallMediaRoomProps, 'callType' | 'isGroup'>;

export const GroupAudioCall: React.FC<GroupAudioCallProps> = (props) => (
  <CallMediaRoom {...props} callType="audio" isGroup />
);
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CancelCallButton,
  PaginatedGridLayout,
  StreamCall,
  ToggleAudioPreviewButton,
  ToggleVideoPreviewButton,
  useCallStateHooks,
  useStreamVideoClient,
  type Call
} from '@stream-io/video-react-sdk';
import { UserPlus } from 'lucide-react';
import { createClassNames } from '../../utils/cx';
import styles from './CallOverlay.module.css';

const cx = createClassNames(styles);

const StreamCallStage: React.FC<Pick<StreamCallRoomProps, 'canInvite' | 'onOpenInvite' | 'onLeave' | 'videoEnabled'>> = ({
  canInvite,
  onOpenInvite,
  onLeave,
  videoEnabled
}) => {
  const { useParticipants } = useCallStateHooks();
  const participants = useParticipants();
  const visibleSessionIds = useMemo(() => {
    const participantByUser = new Map<string, (typeof participants)[number]>();
    participants.forEach((participant) => {
      const current = participantByUser.get(participant.userId);
      if (!current || participant.isLocalParticipant) {
        participantByUser.set(participant.userId, participant);
      }
    });
    return new Set(Array.from(participantByUser.values(), (participant) => participant.sessionId));
  }, [participants]);

  return (
    <div className={cx('collab-call-stream-room', videoEnabled ? 'is-video' : 'is-audio')}>
      <div className={cx('collab-call-stream-layout')}>
        <PaginatedGridLayout
          filterParticipants={(participant) => visibleSessionIds.has(participant.sessionId)}
        />
      </div>
      <div className={cx('collab-call-stream-controls')}>
        <ToggleAudioPreviewButton />
        <ToggleVideoPreviewButton />
        {canInvite && (
          <button
            type="button"
            className={cx('collab-call-stream-invite')}
            aria-label="Invite teammates"
            title="Invite teammates"
            onClick={onOpenInvite}
          >
            <UserPlus size={18} aria-hidden="true" />
          </button>
        )}
        <CancelCallButton
          caption="Leave call"
          onClick={() => { void onLeave(); }}
        />
      </div>
    </div>
  );
};

export interface StreamCallRoomProps {
  callId: string;
  memberIds: string[];
  videoEnabled: boolean;
  isOutgoing: boolean;
  canInvite: boolean;
  onOpenInvite: () => void;
  onLeave: () => void;
}

export const StreamCallRoom: React.FC<StreamCallRoomProps> = ({
  callId,
  memberIds,
  videoEnabled,
  isOutgoing,
  canInvite,
  onOpenInvite,
  onLeave
}) => {
  const client = useStreamVideoClient();
  const [call, setCall] = useState<Call | null>(null);
  const [error, setError] = useState('');
  const memberKey = JSON.stringify([...new Set(memberIds)].sort());
  const [initialMemberIds] = useState(() => [...new Set(memberIds)].sort());
  const syncedMemberKeyRef = useRef(memberKey);

  useEffect(() => {
    if (!client || !callId) return;

    let cancelled = false;
    const callInstance = client.call('default', callId);

    const join = async () => {
      setError('');
      await callInstance.getOrCreate({
        ring: isOutgoing,
        data: {
          members: initialMemberIds.map((user_id) => ({ user_id, role: 'call_member' }))
        }
      });
      await callInstance.join();
      if (videoEnabled) {
        await callInstance.camera.enable();
      } else {
        await callInstance.camera.disable();
      }
      if (!cancelled) setCall(callInstance);
    };

    void join().catch((joinError: unknown) => {
      if (!cancelled) {
        setError(joinError instanceof Error ? joinError.message : 'Unable to join the Stream call.');
      }
    });

    return () => {
      cancelled = true;
      setCall(null);
      void callInstance.leave();
    };
  }, [callId, client, initialMemberIds, isOutgoing, videoEnabled]);

  useEffect(() => {
    if (!call || memberKey === syncedMemberKeyRef.current) return;
    const currentMemberIds = JSON.parse(memberKey) as string[];
    const previousMemberIds = new Set(JSON.parse(syncedMemberKeyRef.current) as string[]);
    const addedMemberIds = currentMemberIds.filter((userId) => !previousMemberIds.has(userId));
    if (!addedMemberIds.length) {
      syncedMemberKeyRef.current = memberKey;
      return;
    }

    void call.updateCallMembers({
      update_members: addedMemberIds.map((user_id) => ({ user_id, role: 'call_member' }))
    }).then(() => {
      syncedMemberKeyRef.current = memberKey;
    }).catch((membershipError: unknown) => {
      console.error('Unable to add invited participants to the Stream call:', membershipError);
    });
  }, [call, memberKey]);

  if (error) {
    return (
      <div role="alert">
        <p>{error}</p>
        <button type="button" onClick={onLeave}>Leave call</button>
      </div>
    );
  }

  if (!call) return <div>Connecting call...</div>;

  return (
    <StreamCall call={call}>
      <StreamCallStage
        canInvite={canInvite}
        onOpenInvite={onOpenInvite}
        onLeave={onLeave}
        videoEnabled={videoEnabled}
      />
    </StreamCall>
  );
};

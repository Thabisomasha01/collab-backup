import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LiveKitRoom,
  RoomAudioRenderer,
  VideoTrack,
  useConnectionState,
  useLocalParticipant,
  useParticipants,
  useRoomContext,
  useTracks
} from '@livekit/components-react';
import { ConnectionState, Track } from 'livekit-client';
import { Mic, MicOff, PhoneOff, UserPlus, Video, VideoOff } from 'lucide-react';
import { api } from '../../services/api';
import type { NormalizedCallParticipant } from '../../context/messagesCallShared';
import { getUserInitials } from '../../context/DashboardContext';
import { createClassNames } from '../../utils/cx';
import styles from './CallOverlay.module.css';

const cx = createClassNames(styles);

interface CallMediaRoomProps {
  roomName: string;
  callType: 'audio' | 'video';
  isGroup: boolean;
  currentUid: string;
  currentName: string;
  currentAvatar?: string;
  participants: NormalizedCallParticipant[];
  canInvite: boolean;
  onEndCall: () => Promise<void>;
  onOpenInvite: () => void;
  resolveAvatar: (uid: string, explicitAvatar?: string) => string;
}

const CallAvatar: React.FC<{ src?: string; initials: string }> = ({ src, initials }) => (
  src ? (
    <img
      src={src}
      alt=""
      referrerPolicy="no-referrer"
      className={cx('collab-call-profile-image')}
    />
  ) : (
    <span className={cx('collab-call-avatar-initials')}>{initials}</span>
  )
);

export const CallMediaRoom: React.FC<CallMediaRoomProps> = (props) => {
  const [token, setToken] = useState('');
  const [tokenError, setTokenError] = useState('');

  useEffect(() => {
    let active = true;
    api
      .post('/livekit/token', { roomName: props.roomName })
      .then((response) => {
        const nextToken = response?.data?.token;
        if (typeof nextToken !== 'string' || !nextToken) {
          throw new Error('The call token response was invalid.');
        }
        if (active) setToken(nextToken);
      })
      .catch((error: unknown) => {
        if (active) {
          setTokenError(error instanceof Error ? error.message : 'Unable to join the call.');
        }
      });
    return () => {
      active = false;
    };
  }, [props.roomName]);

  if (tokenError) {
    return (
      <>
        <div className={cx('collab-call-stage', props.callType === 'video' ? 'is-video' : 'is-audio')}>
          <p className={cx('collab-call-inline-error')} role="alert">{tokenError}</p>
        </div>
        <footer className={cx('collab-call-controls')}>
          <button type="button" className={cx('collab-call-hangup')} onClick={props.onEndCall}>
            <PhoneOff size={18} aria-hidden="true" />
            <span className={cx('collab-call-control-label')}>End call</span>
          </button>
        </footer>
      </>
    );
  }

  if (!token) {
    return (
      <>
        <div className={cx('collab-call-stage', props.callType === 'video' ? 'is-video' : 'is-audio')}>
          <span className={cx('collab-call-participant-state')}>Securing call connection…</span>
        </div>
        <footer className={cx('collab-call-controls')}>
          <button type="button" className={cx('collab-call-hangup')} onClick={props.onEndCall}>
            <PhoneOff size={18} aria-hidden="true" />
            <span className={cx('collab-call-control-label')}>End call</span>
          </button>
        </footer>
      </>
    );
  }

  return (
    <LiveKitRoom
      serverUrl={import.meta.env.VITE_LIVEKIT_URL || 'wss://collab-5qbdd0de.livekit.cloud'}
      token={token}
      connect
      audio
      video={props.callType === 'video'}
      onError={(error) => setTokenError(error.message)}
      style={{ display: 'contents' }}
    >
      <RoomAudioRenderer />
      <ConnectedCallMedia {...props} />
    </LiveKitRoom>
  );
};

const ConnectedCallMedia: React.FC<CallMediaRoomProps> = ({
  callType,
  isGroup,
  currentUid,
  currentName,
  currentAvatar,
  participants: callParticipants,
  canInvite,
  onEndCall,
  onOpenInvite,
  resolveAvatar
}) => {
  const room = useRoomContext();
  const connectionState = useConnectionState();
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled } = useLocalParticipant();
  const roomParticipants = useParticipants();
  const cameraTracks = useTracks([Track.Source.Camera]);
  const leavingRef = useRef(false);
  const connectedRef = useRef(false);
  const isMuted = !isMicrophoneEnabled;
  const isCameraOff = !isCameraEnabled;

  useEffect(() => {
    if (connectionState === ConnectionState.Connected) {
      connectedRef.current = true;
    } else if (connectionState === ConnectionState.Disconnected && connectedRef.current && !leavingRef.current) {
      leavingRef.current = true;
      void onEndCall();
    }
  }, [connectionState, onEndCall]);

  const statusLabel = useMemo(() => {
    switch (connectionState) {
      case ConnectionState.Connected:
        return 'Connected';
      case ConnectionState.Connecting:
      case ConnectionState.Reconnecting:
        return 'Connecting…';
      default:
        return 'Disconnected';
    }
  }, [connectionState]);

  const remoteCallParticipants = callParticipants.filter(
    (participant) => participant.firebaseUid !== currentUid &&
      !['declined', 'missed', 'ended', 'left', 'rejected'].includes(String(participant.status || '').toLowerCase())
  );
  const getCameraTrack = (identity: string) =>
    cameraTracks.find((reference) => reference.participant.identity === identity && reference.publication.track);
  const getRoomParticipant = (identity: string) =>
    roomParticipants.find((participant) => participant.identity === identity);

  const leaveRoom = async () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    await room.disconnect();
    await onEndCall();
  };

  const toggleMicrophone = async () => {
    const enabled = !isMicrophoneEnabled;
    await localParticipant.setMicrophoneEnabled(enabled);
  };

  const toggleCamera = async () => {
    const enabled = !isCameraEnabled;
    await localParticipant.setCameraEnabled(enabled);
  };

  const renderParticipantVideo = (identity: string, className: string) => {
    const cameraTrack = getCameraTrack(identity);
    return cameraTrack ? <VideoTrack trackRef={cameraTrack} className={className} /> : null;
  };

  const renderLocalTile = () => (
    <div className={cx('collab-call-participant-tile')}>
      {!isCameraOff && getCameraTrack(currentUid) ? (
        renderParticipantVideo(currentUid, cx('collab-call-participant-video'))
      ) : (
        <div className={cx('collab-call-participant-avatar')}>
          <CallAvatar src={currentAvatar} initials={getUserInitials(currentName)} />
        </div>
      )}
      <div className={cx('collab-call-tile-scrim')}>
        <span className={cx('collab-call-participant-name')}>{currentName} (You)</span>
        {isMuted && <span className={cx('collab-call-tile-status')}>Muted</span>}
      </div>
    </div>
  );

  const renderRemoteTile = (participant: NormalizedCallParticipant) => {
    const liveParticipant = getRoomParticipant(participant.firebaseUid);
    const hasVideo = Boolean(liveParticipant?.isCameraEnabled && getCameraTrack(participant.firebaseUid));
    const isParticipantMuted = liveParticipant ? !liveParticipant.isMicrophoneEnabled : participant.isMuted;
    return (
      <div key={participant.firebaseUid} className={cx('collab-call-participant-tile')}>
        {hasVideo ? (
          renderParticipantVideo(participant.firebaseUid, cx('collab-call-participant-video'))
        ) : (
          <div className={cx('collab-call-participant-avatar', participant.status === 'ringing' && 'is-ringing')}>
            <CallAvatar
              src={resolveAvatar(participant.firebaseUid, participant.profileImage)}
              initials={participant.initials || getUserInitials(participant.name)}
            />
          </div>
        )}
        <div className={cx('collab-call-tile-scrim')}>
          <span className={cx('collab-call-participant-name')}>{participant.name}</span>
          <span className={cx('collab-call-tile-status')}>
            {participant.status === 'ringing'
              ? 'Ringing…'
              : !liveParticipant
                ? 'Connecting…'
                : isParticipantMuted
                  ? 'Muted'
                  : 'In call'}
          </span>
        </div>
      </div>
    );
  };

  const renderAudioParticipant = (participant: NormalizedCallParticipant) => {
    const liveParticipant = getRoomParticipant(participant.firebaseUid);
    const isParticipantMuted = liveParticipant ? !liveParticipant.isMicrophoneEnabled : participant.isMuted;
    return (
      <div
        key={participant.firebaseUid}
        className={cx(isGroup ? 'collab-call-audio-card' : 'collab-call-audio-participant')}
      >
        <div className={cx(isGroup ? 'collab-call-audio-avatar' : 'collab-call-avatar', participant.status === 'ringing' && 'is-ringing')}>
          <CallAvatar
            src={resolveAvatar(participant.firebaseUid, participant.profileImage)}
            initials={participant.initials || getUserInitials(participant.name)}
          />
        </div>
        <span className={cx(isGroup ? 'collab-call-participant-name' : 'collab-call-audio-name')}>
          {participant.name}
        </span>
        <span className={cx('collab-call-participant-state')}>
          {participant.status === 'ringing'
            ? 'Ringing…'
            : !liveParticipant
              ? 'Connecting…'
              : isParticipantMuted
                ? 'Muted'
                : 'In call'}
        </span>
      </div>
    );
  };

  const renderLocalAudioTile = () => (
    <div className={cx('collab-call-audio-card')}>
      <div className={cx('collab-call-audio-avatar')}>
        <CallAvatar src={currentAvatar} initials={getUserInitials(currentName)} />
      </div>
      <span className={cx('collab-call-participant-name')}>{currentName} (You)</span>
      <span className={cx('collab-call-participant-state')}>{isMuted ? 'Muted' : 'In call'}</span>
    </div>
  );

  return (
    <>
      <div className={cx('collab-call-stage', callType === 'video' ? 'is-video' : 'is-audio')}>
        <span className={cx('collab-call-participant-state')}>{statusLabel}</span>
        {callType === 'video' ? (
          <div className={cx('collab-call-participants', 'is-video')}>
            {renderLocalTile()}
            {remoteCallParticipants.map(renderRemoteTile)}
          </div>
        ) : (
          <div className={cx('collab-call-participants', 'is-audio', isGroup && 'is-group-grid')}>
            {isGroup && renderLocalAudioTile()}
            {remoteCallParticipants.length
              ? remoteCallParticipants.map(renderAudioParticipant)
              : <div className={cx('collab-call-audio-participant')}>
                  <div className={cx('collab-call-avatar')}>
                    <CallAvatar
                      src={currentAvatar}
                      initials={getUserInitials(currentName)}
                    />
                  </div>
                  <span className={cx('collab-call-audio-name')}>Waiting for participants</span>
                  <span className={cx('collab-call-participant-state')}>{statusLabel}</span>
                </div>}
          </div>
        )}
      </div>

      <footer className={cx('collab-call-controls')}>
        <button
          type="button"
          className={cx('collab-call-control', isMuted && 'is-active')}
          aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'}
          title={isMuted ? 'Unmute' : 'Mute'}
          onClick={() => void toggleMicrophone()}
        >
          {isMuted ? <MicOff size={18} aria-hidden="true" /> : <Mic size={18} aria-hidden="true" />}
          <span className={cx('collab-call-control-label')}>{isMuted ? 'Unmute' : 'Mute'}</span>
        </button>
        {callType === 'video' && (
          <button
            type="button"
            className={cx('collab-call-control', isCameraOff && 'is-active')}
            aria-label={isCameraOff ? 'Turn camera on' : 'Turn camera off'}
            title={isCameraOff ? 'Camera on' : 'Camera off'}
            onClick={() => void toggleCamera()}
          >
            {isCameraOff ? <VideoOff size={18} aria-hidden="true" /> : <Video size={18} aria-hidden="true" />}
            <span className={cx('collab-call-control-label')}>{isCameraOff ? 'Camera off' : 'Camera'}</span>
          </button>
        )}
        {canInvite && (
          <button type="button" className={cx('collab-call-control')} aria-label="Add people to call" onClick={onOpenInvite}>
            <UserPlus size={18} aria-hidden="true" />
            <span className={cx('collab-call-control-label')}>Add</span>
          </button>
        )}
        <button type="button" className={cx('collab-call-hangup')} aria-label="End call" onClick={() => void leaveRoom()}>
          <PhoneOff size={18} aria-hidden="true" />
          <span className={cx('collab-call-control-label')}>End call</span>
        </button>
      </footer>
    </>
  );
};
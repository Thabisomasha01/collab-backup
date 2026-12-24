import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  LiveKitRoom,
  RoomAudioRenderer,
  VideoTrack,
  useLocalParticipant,
  useParticipants,
  useRoomContext,
  useTracks
} from '@livekit/components-react';
import { DisconnectReason, LogLevel, RoomEvent, Track, setLogLevel } from 'livekit-client';

setLogLevel(LogLevel.silent);
import { Mic, MicOff, PhoneOff, RefreshCw, UserPlus, Video, VideoOff } from 'lucide-react';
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

type CallConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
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
  const { onEndCall } = props;
  const [token, setToken] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [tokenError, setTokenError] = useState('');
  const [tokenLoading, setTokenLoading] = useState(true);
  const [mediaError, setMediaError] = useState('');
  const [connectionState, setConnectionState] = useState<CallConnectionState>('connecting');
  const leavingRef = useRef(false);
  const endingRef = useRef(false);
  const tokenRequestIdRef = useRef(0);

  const endCall = useCallback(async () => {
    if (endingRef.current) return;
    endingRef.current = true;
    leavingRef.current = true;
    try {
      await onEndCall();
    } catch (error) {
      endingRef.current = false;
      leavingRef.current = false;
      setTokenError(getErrorMessage(error, 'Unable to end the call.'));
    }
  }, [onEndCall]);

  const requestCallToken = useCallback(async () => {
    const requestId = tokenRequestIdRef.current + 1;
    tokenRequestIdRef.current = requestId;
    try {
      const response = await api.post('/livekit/token', { roomName: props.roomName });
      const nextToken = response?.data?.token;
      const nextServerUrl = response?.data?.serverUrl;
      if (typeof nextToken !== 'string' || !nextToken) {
        throw new Error('The call token response was invalid.');
      }
      if (typeof nextServerUrl !== 'string' || !nextServerUrl) {
        throw new Error('The LiveKit server URL response was invalid.');
      }
      if (tokenRequestIdRef.current === requestId) {
        setToken(nextToken);
        setServerUrl(nextServerUrl);
      }
    } catch (error: unknown) {
      if (tokenRequestIdRef.current === requestId) {
        setTokenError(error instanceof Error ? error.message : 'Unable to join the call.');
      }
    } finally {
      if (tokenRequestIdRef.current === requestId) setTokenLoading(false);
    }
  }, [props.roomName]);

  useEffect(() => {
    void requestCallToken();
    return () => {
      tokenRequestIdRef.current += 1;
    };
  }, [requestCallToken]);

  if (tokenError) {
    return (
      <>
        <div className={cx('collab-call-stage', props.callType === 'video' ? 'is-video' : 'is-audio')}>
          <p className={cx('collab-call-inline-error')} role="alert">{tokenError}</p>
        </div>
        <footer className={cx('collab-call-controls')}>
          <button
            type="button"
            className={cx('collab-call-control')}
            onClick={() => {
              setTokenError('');
              setTokenLoading(true);
              void requestCallToken();
            }}
            disabled={tokenLoading}
          >
            <RefreshCw size={18} aria-hidden="true" />
            <span className={cx('collab-call-control-label')}>Retry</span>
          </button>
          <button type="button" className={cx('collab-call-hangup')} onClick={() => void endCall()}>
            <PhoneOff size={18} aria-hidden="true" />
            <span className={cx('collab-call-control-label')}>End call</span>
          </button>
        </footer>
      </>
    );
  }

  if ((!token || !serverUrl) && tokenLoading) {
    return (
      <>
        <div className={cx('collab-call-stage', props.callType === 'video' ? 'is-video' : 'is-audio')}>
          <span className={cx('collab-call-participant-state')}>Securing call connection…</span>
        </div>
        <footer className={cx('collab-call-controls')}>
          <button type="button" className={cx('collab-call-hangup')} onClick={() => void endCall()}>
            <PhoneOff size={18} aria-hidden="true" />
            <span className={cx('collab-call-control-label')}>End call</span>
          </button>
        </footer>
      </>
    );
  }

  return (
    <LiveKitRoom
      serverUrl={serverUrl}
      token={token}
      connect={true}
      audio={true}
      video={props.callType === 'video'}
      options={{ adaptiveStream: true, dynacast: true }}
      onConnected={() => {
        setConnectionState('connected');
        setMediaError('');
      }}
      onDisconnected={(reason) => {
        if (!leavingRef.current) {
          setConnectionState('disconnected');
          setMediaError(
            reason === DisconnectReason.DUPLICATE_IDENTITY
              ? 'Another device joined this call. Reconnect to continue.'
              : reason === DisconnectReason.PARTICIPANT_REMOVED
                ? 'You were removed from this call.'
                : 'The call connection was interrupted. Try reconnecting.'
          );
        }
      }}
      onMediaDeviceFailure={(failure, kind) => {
        const deviceName = kind === 'audioinput' ? 'Microphone' : kind === 'videoinput' ? 'Camera' : 'Media device';
        setMediaError(`${deviceName} is unavailable${failure ? ` (${String(failure)})` : ''}. Check its permission and try again.`);
      }}
      onError={(error) => setMediaError(error.message)}
      style={{ display: 'contents' }}
    >
      <RoomAudioRenderer />
      <ConnectedCallMedia
        {...props}
        leavingRef={leavingRef}
        connectionState={connectionState}
        mediaError={mediaError}
        setConnectionState={setConnectionState}
        setMediaError={setMediaError}
        onEndCall={endCall}
      />
    </LiveKitRoom>
  );
};

const ConnectedCallMedia: React.FC<CallMediaRoomProps & {
  leavingRef: React.MutableRefObject<boolean>;
  connectionState: CallConnectionState;
  mediaError: string;
  setConnectionState: React.Dispatch<React.SetStateAction<CallConnectionState>>;
  setMediaError: React.Dispatch<React.SetStateAction<string>>;
}> = ({
  callType,
  roomName,
  isGroup,
  currentUid,
  currentName,
  currentAvatar,
  participants: callParticipants,
  canInvite,
  onEndCall,
  onOpenInvite,
  resolveAvatar,
  leavingRef,
  connectionState,
  mediaError,
  setConnectionState,
  setMediaError
}) => {
  const room = useRoomContext();
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled } = useLocalParticipant();
  const roomParticipants = useParticipants();
  const cameraTracks = useTracks([Track.Source.Camera]);
  const isMuted = !isMicrophoneEnabled;
  const isCameraOff = !isCameraEnabled;

  useEffect(() => {
    const handleReconnecting = () => setConnectionState('reconnecting');
    const handleReconnected = () => {
      setConnectionState('connected');
      setMediaError('');
    };
    room.on(RoomEvent.Reconnecting, handleReconnecting);
    room.on(RoomEvent.Reconnected, handleReconnected);
    return () => {
      room.off(RoomEvent.Reconnecting, handleReconnecting);
      room.off(RoomEvent.Reconnected, handleReconnected);
    };
  }, [room, setConnectionState, setMediaError]);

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
    await onEndCall();
    void room.disconnect().catch((error: unknown) => {
      console.error('Unable to disconnect from the LiveKit room:', error);
    });
  };

  const toggleMicrophone = async () => {
    const enabled = !isMicrophoneEnabled;
    try {
      await localParticipant.setMicrophoneEnabled(enabled);
      setMediaError('');
    } catch (error: unknown) {
      setMediaError(`${enabled ? 'Microphone could not be enabled' : 'Microphone could not be muted'}. ${getErrorMessage(error, 'Check microphone permissions and try again.')}`);
    }
  };

  const toggleCamera = async () => {
    const enabled = !isCameraEnabled;
    try {
      await localParticipant.setCameraEnabled(enabled);
      setMediaError('');
    } catch (error: unknown) {
      setMediaError(`${enabled ? 'Camera could not be enabled' : 'Camera could not be turned off'}. ${getErrorMessage(error, 'Check camera permissions and try again.')}`);
    }
  };

  const recoverConnection = async () => {
    if (leavingRef.current) return;
    setConnectionState('reconnecting');
    setMediaError('Reconnecting to the call…');
    try {
      const response = await api.post('/livekit/token', { roomName });
      const nextToken = response?.data?.token;
      const nextServerUrl = response?.data?.serverUrl;
      if (typeof nextToken !== 'string' || !nextToken || typeof nextServerUrl !== 'string' || !nextServerUrl) {
        throw new Error('The call token response was invalid.');
      }
      await room.connect(nextServerUrl, nextToken);
      setConnectionState('connected');
      setMediaError('');
    } catch (error: unknown) {
      setConnectionState('disconnected');
      setMediaError(`Unable to reconnect. ${getErrorMessage(error, 'Check your connection and try again.')}`);
    }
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
        {(mediaError || connectionState === 'reconnecting' || connectionState === 'disconnected') && (
          <div className={cx('collab-call-inline-error')} role="status">
            <span>{mediaError || (connectionState === 'reconnecting' ? 'Reconnecting to the call…' : 'Call disconnected.')}</span>
            {connectionState === 'disconnected' && (
              <button
                type="button"
                className={cx('collab-call-control')}
                onClick={() => void recoverConnection()}
                aria-label="Reconnect to call"
              >
                <RefreshCw size={16} aria-hidden="true" />
                <span className={cx('collab-call-control-label')}>Reconnect</span>
              </button>
            )}
          </div>
        )}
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
          disabled={connectionState !== 'connected'}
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
            disabled={connectionState !== 'connected'}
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
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CallingState,
  PaginatedGridLayout,
  ParticipantsAudio,
  StreamCall,
  useCall,
  useCallStateHooks,
  useStreamVideoClient,
  type Call
} from '@stream-io/video-react-sdk';
import {
  AlertCircle,
  Mic,
  MicOff,
  PhoneOff,
  UserPlus,
  Video,
  VideoOff
} from 'lucide-react';
import type { NormalizedCallParticipant } from '../../context/messagesCallShared';
import { createClassNames } from '../../utils/cx';
import styles from './CallOverlay.module.css';

const cx = createClassNames(styles);

export interface StreamCallMediaState {
  callId: string;
  callingState: 'joining' | 'joined' | 'reconnecting' | 'failed' | 'unavailable';
  hasRemoteParticipant: boolean;
  remoteCount: number;
}

const WaitingAvatarMedia: React.FC<{
  src?: string;
  initials?: string;
  alt?: string;
}> = ({ src, initials = 'TM', alt = '' }) => {
  const [failedSrc, setFailedSrc] = useState('');
  const cleanSrc = String(src || '').trim();
  if (cleanSrc && failedSrc !== cleanSrc) {
    return (
      <img
        src={cleanSrc}
        alt={alt}
        referrerPolicy="no-referrer"
        className={cx('collab-call-profile-image')}
        onError={() => setFailedSrc(cleanSrc)}
      />
    );
  }
  return <span className={cx('collab-call-avatar-initials')}>{initials}</span>;
};

interface WaitingStageProps {
  videoEnabled: boolean;
  isRinging: boolean;
  isGroupCall: boolean;
  remoteName: string;
  remoteAvatar: string;
  remoteInitials: string;
  groupAvatars: NormalizedCallParticipant[];
  statusLabel: string;
  subLabel: string;
}

const OutgoingCallVisual: React.FC<WaitingStageProps> = ({
  videoEnabled,
  isRinging,
  isGroupCall,
  remoteName,
  remoteAvatar,
  remoteInitials,
  groupAvatars,
  statusLabel,
  subLabel
}) => (
  <div className={cx('collab-call-waiting-body')}>
    {isGroupCall && groupAvatars.length > 0 ? (
      <div className={cx('collab-call-waiting-stack')} aria-hidden="true">
        {groupAvatars.slice(0, 3).map((person) => (
          <span
            key={person.firebaseUid}
            className={cx('collab-call-waiting-stack-avatar', isRinging && 'is-ringing')}
          >
            <WaitingAvatarMedia
              src={person.profileImage}
              initials={person.initials}
              alt={person.name}
            />
          </span>
        ))}
      </div>
    ) : (
      <div
        className={cx(
          videoEnabled ? 'collab-call-video-avatar' : 'collab-call-avatar',
          isRinging && 'is-ringing'
        )}
        aria-hidden="true"
      >
        <WaitingAvatarMedia
          src={remoteAvatar}
          initials={remoteInitials}
          alt={remoteName}
        />
      </div>
    )}

    <div className={cx('collab-call-waiting-copy')}>
      <strong className={cx(videoEnabled ? 'collab-call-placeholder-name' : 'collab-call-audio-name')}>
        {remoteName || 'Team call'}
      </strong>
      <span className={cx(videoEnabled ? 'collab-call-ring-sublabel' : 'collab-call-waiting-status')}>
        {statusLabel}
      </span>
      {subLabel && (
        <span className={cx('collab-call-waiting-meta')}>
          {subLabel}
        </span>
      )}
    </div>
  </div>
);

interface VoiceStageParticipant {
  uid: string;
  name: string;
  initials: string;
  profileImage?: string;
  isLocal: boolean;
  isSpeaking: boolean;
  isMuted: boolean;
  status: 'connected' | 'ringing' | 'connecting';
}

const VoiceCallStage: React.FC<{
  participants: VoiceStageParticipant[];
  isGroupCall: boolean;
  isRinging: boolean;
  statusLabel: string;
  subLabel: string;
}> = ({ participants, isGroupCall, isRinging, statusLabel, subLabel }) => {
  const remoteParticipants = participants.filter((p) => !p.isLocal);
  const singlePeer = remoteParticipants[0] || participants[0];

  if (!isGroupCall && singlePeer) {
    return (
      <div className={cx('collab-call-voice-stage')}>
        <div className={cx('collab-call-waiting-body')}>
          <div
            className={cx(
              'collab-call-avatar',
              (singlePeer.status === 'ringing' || isRinging) && 'is-ringing',
              singlePeer.isSpeaking && 'is-speaking'
            )}
            aria-hidden="true"
          >
            <WaitingAvatarMedia
              src={singlePeer.profileImage}
              initials={singlePeer.initials}
              alt={singlePeer.name}
            />
          </div>
          <div className={cx('collab-call-waiting-copy')}>
            <strong className={cx('collab-call-audio-name')}>{singlePeer.name}</strong>
            <span className={cx('collab-call-waiting-status')}>
              {singlePeer.status === 'ringing'
                ? 'Ringing…'
                : singlePeer.status === 'connected'
                  ? singlePeer.isSpeaking
                    ? 'Speaking…'
                    : singlePeer.isMuted
                      ? 'Muted'
                      : 'Connected'
                  : statusLabel}
            </span>
            {singlePeer.status !== 'connected' && subLabel && (
              <span className={cx('collab-call-waiting-meta')}>{subLabel}</span>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={cx('collab-call-voice-group-stage')}>
      <div className={cx('collab-call-voice-grid', participants.length <= 2 && 'is-duo')}>
        {participants.map((person) => (
          <div
            key={person.uid}
            className={cx(
              'collab-call-voice-card',
              person.isSpeaking && 'is-speaking',
              person.status === 'ringing' && 'is-ringing'
            )}
          >
            <div
              className={cx(
                'collab-call-voice-card-avatar',
                person.status === 'ringing' && 'is-ringing',
                person.isSpeaking && 'is-speaking'
              )}
              aria-hidden="true"
            >
              <WaitingAvatarMedia
                src={person.profileImage}
                initials={person.initials}
                alt={person.name}
              />
            </div>
            <div className={cx('collab-call-voice-card-copy')}>
              <strong className={cx('collab-call-voice-card-name')}>
                {person.isLocal ? 'You' : person.name}
              </strong>
              <span className={cx('collab-call-voice-card-status')}>
                {person.status === 'ringing' ? (
                  'Ringing…'
                ) : person.status === 'connecting' ? (
                  'Connecting…'
                ) : person.isMuted ? (
                  <>
                    <MicOff size={12} aria-hidden="true" />
                    <span>Muted</span>
                  </>
                ) : person.isSpeaking ? (
                  'Speaking'
                ) : (
                  'Connected'
                )}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

interface StreamCallStageProps extends Pick<
  StreamCallRoomProps,
  'canInvite' | 'onOpenInvite' | 'onLeave' | 'videoEnabled' | 'currentUid' | 'participants' | 'onMediaStateChange'
> {
  callId: string;
  isRinging: boolean;
  isGroupCall: boolean;
  remoteName: string;
  remoteAvatar: string;
  remoteInitials: string;
  groupAvatars: NormalizedCallParticipant[];
  statusLabel: string;
  subLabel: string;
  mediaWarning: string;
}

const StreamCallStage: React.FC<StreamCallStageProps> = ({
  callId,
  currentUid,
  participants: backendParticipants,
  canInvite,
  onOpenInvite,
  onLeave,
  videoEnabled,
  isRinging,
  isGroupCall,
  remoteName,
  remoteAvatar,
  remoteInitials,
  groupAvatars,
  statusLabel,
  subLabel,
  mediaWarning,
  onMediaStateChange
}) => {
  const call = useCall();
  const {
    useCallCallingState,
    useParticipants,
    useMicrophoneState,
    useCameraState
  } = useCallStateHooks();
  const callingState = useCallCallingState();
  const streamParticipants = useParticipants();
  const { microphone, isMute: isMicMuted } = useMicrophoneState();
  const { camera, isMute: isCamMuted } = useCameraState();
  const [toggleError, setToggleError] = useState('');

  const dedupedStreamParticipants = useMemo(() => {
    const participantByUser = new Map<string, (typeof streamParticipants)[number]>();
    streamParticipants.forEach((participant) => {
      const current = participantByUser.get(participant.userId);
      if (!current || participant.isLocalParticipant) {
        participantByUser.set(participant.userId, participant);
      }
    });
    return Array.from(participantByUser.values());
  }, [streamParticipants]);

  const visibleSessionIds = useMemo(
    () => new Set(dedupedStreamParticipants.map((participant) => participant.sessionId)),
    [dedupedStreamParticipants]
  );

  const remoteStreamParticipants = dedupedStreamParticipants.filter(
    (participant) => !participant.isLocalParticipant
  );
  const hasRemoteParticipant = remoteStreamParticipants.length > 0;

  useEffect(() => {
    if (!onMediaStateChange) return;
    let mappedState: StreamCallMediaState['callingState'] = 'joining';
    if (callingState === CallingState.JOINED) {
      mappedState = 'joined';
    } else if (callingState === CallingState.RECONNECTING || callingState === CallingState.MIGRATING) {
      mappedState = 'reconnecting';
    } else if (callingState === CallingState.LEFT) {
      mappedState = 'unavailable';
    }
    onMediaStateChange({
      callId,
      callingState: mappedState,
      hasRemoteParticipant,
      remoteCount: remoteStreamParticipants.length
    });
  }, [callId, callingState, hasRemoteParticipant, onMediaStateChange, remoteStreamParticipants.length]);

  const voiceParticipants = useMemo<VoiceStageParticipant[]>(() => {
    const byUid = new Map<string, VoiceStageParticipant>();

    const getInitials = (name: string) => {
      const parts = name.trim().split(/\s+/).filter(Boolean);
      if (!parts.length) return 'TM';
      return parts.slice(0, 2).map((p) => p[0]?.toUpperCase() || '').join('');
    };

    backendParticipants
      .filter((participant) => ['ringing', 'accepted'].includes(String(participant.status || 'ringing').toLowerCase()))
      .forEach((participant) => {
        const isLocal = participant.firebaseUid === currentUid;
        byUid.set(participant.firebaseUid, {
          uid: participant.firebaseUid,
          name: participant.name || 'Teammate',
          initials: participant.initials || getInitials(participant.name || 'TM'),
          profileImage: participant.profileImage,
          isLocal,
          isSpeaking: false,
          isMuted: isLocal ? Boolean(isMicMuted) : false,
          status: isLocal
            ? 'connected'
            : String(participant.status || '').toLowerCase() === 'ringing'
              ? 'ringing'
              : 'connecting'
        });
      });

    dedupedStreamParticipants.forEach((participant) => {
      const uid = participant.userId;
      const existing = byUid.get(uid);
      const publishedTracks = Array.isArray(participant.publishedTracks)
        ? participant.publishedTracks
        : [];
      const hasAudioTrack = publishedTracks.some((track) => String(track).toLowerCase().includes('audio'));
      const displayName = existing?.name || participant.name || (participant.isLocalParticipant ? 'You' : remoteName || 'Teammate');
      byUid.set(uid, {
        uid,
        name: displayName,
        initials: existing?.initials || getInitials(displayName),
        profileImage: existing?.profileImage || participant.image || (!participant.isLocalParticipant && !isGroupCall ? remoteAvatar : undefined),
        isLocal: Boolean(participant.isLocalParticipant || uid === currentUid),
        isSpeaking: Boolean(participant.isSpeaking),
        isMuted: participant.isLocalParticipant ? Boolean(isMicMuted) : !hasAudioTrack,
        status: 'connected'
      });
    });

    if (!byUid.size && remoteName) {
      byUid.set('remote-placeholder', {
        uid: 'remote-placeholder',
        name: remoteName,
        initials: remoteInitials,
        profileImage: remoteAvatar,
        isLocal: false,
        isSpeaking: false,
        isMuted: false,
        status: isRinging ? 'ringing' : 'connecting'
      });
    }

    return Array.from(byUid.values()).sort((a, b) => {
      if (a.isLocal !== b.isLocal) return a.isLocal ? 1 : -1;
      if (a.status !== b.status) {
        if (a.status === 'connected') return -1;
        if (b.status === 'connected') return 1;
      }
      return a.name.localeCompare(b.name);
    });
  }, [
    backendParticipants,
    currentUid,
    dedupedStreamParticipants,
    isGroupCall,
    isMicMuted,
    isRinging,
    remoteAvatar,
    remoteInitials,
    remoteName
  ]);

  const handleToggleMic = async () => {
    setToggleError('');
    try {
      await microphone.toggle();
    } catch (error) {
      setToggleError(error instanceof Error ? error.message : 'Unable to toggle microphone.');
    }
  };

  const handleToggleCamera = async () => {
    setToggleError('');
    try {
      await camera.toggle();
    } catch (error) {
      setToggleError(error instanceof Error ? error.message : 'Unable to toggle camera.');
    }
  };

  const showOutgoingVideoOverlay = videoEnabled && isRinging && !hasRemoteParticipant;
  const activeWarning = toggleError || mediaWarning;
  const isReconnecting = callingState === CallingState.RECONNECTING || callingState === CallingState.MIGRATING;

  return (
    <div className={cx('collab-call-stream-room', videoEnabled ? 'is-video' : 'is-audio')}>
      {(activeWarning || isReconnecting) && (
        <div className={cx('collab-call-media-banner', isReconnecting && 'is-warning')} role="status">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{isReconnecting ? 'Reconnecting audio & video…' : activeWarning}</span>
        </div>
      )}

      {videoEnabled ? (
        <div className={cx('collab-call-stream-layout')}>
          <PaginatedGridLayout
            filterParticipants={(participant) => visibleSessionIds.has(participant.sessionId)}
          />
          {showOutgoingVideoOverlay && (
            <div className={cx('collab-call-waiting-overlay', 'is-video')}>
              <OutgoingCallVisual
                videoEnabled={true}
                isRinging={isRinging}
                isGroupCall={isGroupCall}
                remoteName={remoteName}
                remoteAvatar={remoteAvatar}
                remoteInitials={remoteInitials}
                groupAvatars={groupAvatars}
                statusLabel={statusLabel}
                subLabel={subLabel}
              />
            </div>
          )}
        </div>
      ) : (
        <>
          <ParticipantsAudio participants={remoteStreamParticipants} />
          <VoiceCallStage
            participants={voiceParticipants}
            isGroupCall={isGroupCall}
            isRinging={isRinging}
            statusLabel={statusLabel}
            subLabel={subLabel}
          />
        </>
      )}

      <div className={cx('collab-call-controls')}>
        <button
          type="button"
          className={cx('collab-call-control', isMicMuted && 'is-active')}
          aria-pressed={Boolean(isMicMuted)}
          aria-label={isMicMuted ? 'Unmute microphone' : 'Mute microphone'}
          onClick={() => { void handleToggleMic(); }}
        >
          {isMicMuted ? <MicOff size={17} aria-hidden="true" /> : <Mic size={17} aria-hidden="true" />}
          <span className={cx('collab-call-control-label')}>{isMicMuted ? 'Unmute' : 'Mute'}</span>
        </button>

        {videoEnabled && (
          <button
            type="button"
            className={cx('collab-call-control', isCamMuted && 'is-active')}
            aria-pressed={Boolean(isCamMuted)}
            aria-label={isCamMuted ? 'Turn camera on' : 'Turn camera off'}
            onClick={() => { void handleToggleCamera(); }}
          >
            {isCamMuted ? <VideoOff size={17} aria-hidden="true" /> : <Video size={17} aria-hidden="true" />}
            <span className={cx('collab-call-control-label')}>{isCamMuted ? 'Camera off' : 'Camera'}</span>
          </button>
        )}

        {canInvite && (
          <button
            type="button"
            className={cx('collab-call-control')}
            aria-label="Invite teammates"
            title="Invite teammates"
            onClick={onOpenInvite}
          >
            <UserPlus size={17} aria-hidden="true" />
            <span className={cx('collab-call-control-label')}>Invite</span>
          </button>
        )}

        <button
          type="button"
          className={cx('collab-call-hangup')}
          onClick={() => {
            if (call) {
              void call.leave().catch(() => {});
            }
            void onLeave();
          }}
        >
          <PhoneOff size={17} aria-hidden="true" />
          <span>{isRinging ? 'Cancel call' : isGroupCall ? 'Leave call' : 'End call'}</span>
        </button>
      </div>
    </div>
  );
};

export interface StreamCallRoomProps {
  callId: string;
  currentUid: string;
  participants: NormalizedCallParticipant[];
  memberIds: string[];
  videoEnabled: boolean;
  isOutgoing: boolean;
  isRinging?: boolean;
  isGroupCall?: boolean;
  remoteName?: string;
  remoteAvatar?: string;
  remoteInitials?: string;
  groupAvatars?: NormalizedCallParticipant[];
  statusText?: string;
  canInvite: boolean;
  onOpenInvite: () => void;
  onLeave: () => void;
  onMediaStateChange?: (state: StreamCallMediaState) => void;
}

export const StreamCallRoom: React.FC<StreamCallRoomProps> = ({
  callId,
  currentUid,
  participants,
  memberIds,
  videoEnabled,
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
  onLeave,
  onMediaStateChange
}) => {
  const client = useStreamVideoClient();
  const [call, setCall] = useState<Call | null>(null);
  const [micMutedBeforeJoin, setMicMutedBeforeJoin] = useState(false);
  const micMutedBeforeJoinRef = useRef(false);
  const [error, setError] = useState('');
  const [mediaWarning, setMediaWarning] = useState('');
  const memberKey = JSON.stringify([...new Set(memberIds)].sort());
  const [initialMemberIds] = useState(() => [...new Set(memberIds)].sort());
  const syncedMemberKeyRef = useRef(memberKey);
  const onMediaStateChangeRef = useRef(onMediaStateChange);
  const videoEnabledRef = useRef(videoEnabled);

  useEffect(() => {
    onMediaStateChangeRef.current = onMediaStateChange;
  }, [onMediaStateChange]);

  useEffect(() => {
    videoEnabledRef.current = videoEnabled;
  }, [videoEnabled]);

  useEffect(() => {
    if (!callId) return;
    if (!client) {
      onMediaStateChangeRef.current?.({
        callId,
        callingState: 'unavailable',
        hasRemoteParticipant: false,
        remoteCount: 0
      });
      return;
    }

    let cancelled = false;
    let joined = false;
    const callInstance = client.call('default', callId);

    const join = async () => {
      setError('');
      setMediaWarning('');
      onMediaStateChangeRef.current?.({
        callId,
        callingState: 'joining',
        hasRemoteParticipant: false,
        remoteCount: 0
      });

      // Avoid Stream's duplicate ring signaling; Socket.IO handles ringing/accept state.
      await callInstance.join({
        create: true,
        data: {
          members: initialMemberIds.map((user_id) => ({ user_id, role: 'call_member' }))
        }
      });
      joined = true;
      if (cancelled) {
        await callInstance.leave().catch(() => {});
        return;
      }

      // Mount the live call room immediately so permission prompts or slow devices
      // never keep the call stuck on "Setting up call…" / "Joining call…".
      setCall(callInstance);
      onMediaStateChangeRef.current?.({
        callId,
        callingState: 'joined',
        hasRemoteParticipant: false,
        remoteCount: 0
      });

      const warnings: string[] = [];
      try {
        if (micMutedBeforeJoinRef.current) {
          await callInstance.microphone.disable();
        } else {
          await callInstance.microphone.enable();
        }
      } catch {
        warnings.push('Microphone permission was denied — others may not hear you.');
      }

      if (videoEnabledRef.current) {
        try {
          await callInstance.camera.enable();
        } catch {
          warnings.push('Camera unavailable — continuing with audio only.');
          await callInstance.camera.disable().catch(() => {});
        }
      } else {
        await callInstance.camera.disable().catch(() => {});
      }

      if (!cancelled && warnings.length > 0) {
        setMediaWarning(warnings.join(' '));
      }
    };

    void join().catch((joinError: unknown) => {
      if (!cancelled) {
        onMediaStateChangeRef.current?.({
          callId,
          callingState: 'failed',
          hasRemoteParticipant: false,
          remoteCount: 0
        });
        setError(joinError instanceof Error ? joinError.message : 'Unable to join the call.');
      }
    });

    return () => {
      cancelled = true;
      setCall(null);
      if (joined) {
        void callInstance.leave().catch(() => {});
      }
    };
  }, [callId, client, initialMemberIds]);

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

  const waitingStatusLabel = isRinging
    ? 'Ringing…'
    : !client
      ? (statusText || 'Connected')
      : statusText || (isOutgoing ? 'Calling…' : 'Connecting…');
  const waitingSubLabel = isRinging
    ? 'Waiting for an answer…'
    : !client
      ? ''
      : call
        ? (statusText === 'Connected' ? '' : 'Connecting audio…')
        : isOutgoing
          ? 'Setting up call…'
          : 'Joining call…';

  if (error) {
    return (
      <div className={cx('collab-call-stream-room', videoEnabled ? 'is-video' : 'is-audio')}>
        <div className={cx('collab-call-stream-error', videoEnabled && 'is-video')} role="alert">
          <div className={cx('collab-call-state-icon', 'is-error')} aria-hidden="true">
            <AlertCircle size={22} />
          </div>
          <p className={cx('collab-call-description')}>{error}</p>
        </div>
        <div className={cx('collab-call-waiting-controls')}>
          <button
            type="button"
            className={cx('collab-call-hangup')}
            onClick={() => { void onLeave(); }}
          >
            <PhoneOff size={16} aria-hidden="true" />
            <span>{isRinging ? 'Cancel call' : isGroupCall ? 'Leave call' : 'End call'}</span>
          </button>
        </div>
      </div>
    );
  }

  if (!call) {
    return (
      <div className={cx('collab-call-stream-room', videoEnabled ? 'is-video' : 'is-audio')}>
        <div className={cx('collab-call-waiting-stage', videoEnabled && 'is-video')}>
          <OutgoingCallVisual
            videoEnabled={videoEnabled}
            isRinging={isRinging || isOutgoing}
            isGroupCall={isGroupCall}
            remoteName={remoteName}
            remoteAvatar={remoteAvatar}
            remoteInitials={remoteInitials}
            groupAvatars={groupAvatars}
            statusLabel={waitingStatusLabel}
            subLabel={waitingSubLabel}
          />
        </div>
        <div className={cx('collab-call-waiting-controls')}>
          <button
            type="button"
            className={cx('collab-call-control', micMutedBeforeJoin && 'is-active')}
            aria-pressed={micMutedBeforeJoin}
            aria-label={micMutedBeforeJoin ? 'Unmute microphone' : 'Mute microphone'}
            onClick={() => {
              const nextMuted = !micMutedBeforeJoinRef.current;
              micMutedBeforeJoinRef.current = nextMuted;
              setMicMutedBeforeJoin(nextMuted);
            }}
          >
            {micMutedBeforeJoin ? <MicOff size={17} aria-hidden="true" /> : <Mic size={17} aria-hidden="true" />}
            <span className={cx('collab-call-control-label')}>{micMutedBeforeJoin ? 'Unmute' : 'Mute'}</span>
          </button>
          {canInvite && (
            <button
              type="button"
              className={cx('collab-call-control')}
              aria-label="Invite teammates"
              title="Invite teammates"
              onClick={onOpenInvite}
            >
              <UserPlus size={17} aria-hidden="true" />
              <span className={cx('collab-call-control-label')}>Invite</span>
            </button>
          )}
          <button
            type="button"
            className={cx('collab-call-hangup')}
            onClick={() => { void onLeave(); }}
          >
            <PhoneOff size={16} aria-hidden="true" />
            <span>{isRinging || isOutgoing ? 'End call' : isGroupCall ? 'Leave call' : 'End call'}</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <StreamCall call={call}>
      <StreamCallStage
        callId={callId}
        currentUid={currentUid}
        participants={participants}
        canInvite={canInvite}
        onOpenInvite={onOpenInvite}
        onLeave={onLeave}
        videoEnabled={videoEnabled}
        isRinging={isRinging}
        isGroupCall={isGroupCall}
        remoteName={remoteName}
        remoteAvatar={remoteAvatar}
        remoteInitials={remoteInitials}
        groupAvatars={groupAvatars}
        statusLabel={waitingStatusLabel}
        subLabel={waitingSubLabel}
        mediaWarning={mediaWarning}
        onMediaStateChange={onMediaStateChange}
      />
    </StreamCall>
  );
};

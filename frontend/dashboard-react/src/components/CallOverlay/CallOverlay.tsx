import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Mic,
  MicOff,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Search,
  UserPlus,
  Video,
  VideoOff,
  X
} from 'lucide-react';
import { getAvatarSource, getUserInitials, useDashboard } from '../../context/DashboardContext';
import { type RemotePeerMedia, useMessagesCall } from '../../context/messagesCallShared';
import { createClassNames } from '../../utils/cx';
import styles from './CallOverlay.module.css';

const cx = createClassNames(styles);

const MAX_CALL_PARTICIPANTS = 4;

type InviteMemberRef =
  | string
  | { firebaseUid?: string; firebase_uid?: string; uid?: string }
  | null
  | undefined;

interface StageParticipant {
  firebaseUid: string;
  name: string;
  initials: string;
  profileImage?: string;
  status: 'ringing' | 'accepted';
  stream: MediaStream | null;
  isMuted?: boolean;
  isCameraOff?: boolean;
}

function formatCallDuration(totalSeconds = 0): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

const CallAvatarMedia: React.FC<{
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

const StreamVideo: React.FC<{
  stream: MediaStream | null;
  muted?: boolean;
  className?: string;
}> = ({ stream, muted = false, className }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      el.play().catch(() => {});
    }
  }, [stream]);

  return <video ref={videoRef} autoPlay playsInline muted={muted} className={className} />;
};

const StreamAudio: React.FC<{ stream: MediaStream | null }> = ({ stream }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      el.play().catch(() => {});
    }
  }, [stream]);

  return <audio ref={audioRef} autoPlay playsInline className={cx('collab-call-audio')} />;
};

export const CallOverlay: React.FC = () => {
  const { currentUser, firebaseUser, projects, accessibleTasks } = useDashboard();
  const {
    activeCall,
    incomingCall,
    startingCall,
    callError,
    dismissCallError,
    localStream,
    remotePeers,
    teammates,
    conversations,
    acceptIncomingCall,
    declineIncomingCall,
    hangUpCall,
    toggleMute,
    toggleCamera,
    inviteToCall
  } = useMessagesCall();

  const [inviteOpenCallId, setInviteOpenCallId] = useState<string | null>(null);
  const [inviteProjectFilter, setInviteProjectFilter] = useState('all');
  const [inviteSearch, setInviteSearch] = useState('');
  const [inviteSelectedUids, setInviteSelectedUids] = useState<string[]>([]);
  const [inviteSending, setInviteSending] = useState(false);

  const currentUid = firebaseUser?.uid || currentUser?.uid || '';
  const activeCallId = activeCall?.call.callId || null;
  const inviteOpen = Boolean(activeCallId && inviteOpenCallId === activeCallId);

  const resolveAvatar = useCallback(
    (uid?: string, explicitAvatar?: string, conversationId?: string): string => {
      if (explicitAvatar) return explicitAvatar;
      const cleanUid = String(uid || '').trim();
      if (!cleanUid) return '';
      if (cleanUid === currentUid) {
        return getAvatarSource(currentUser);
      }
      const matchedConversation = conversationId
        ? conversations.find((c) => c.id === conversationId)
        : undefined;
      const matchedParticipant = matchedConversation?.participants?.find(
        (p) => p.firebaseUid === cleanUid
      );
      if (matchedParticipant) {
        const avatar = getAvatarSource(matchedParticipant);
        if (avatar) return avatar;
      }
      const mate = teammates.find((t) => t.firebaseUid === cleanUid);
      if (mate?.profileImage) return mate.profileImage;
      for (const conv of conversations) {
        const participant = conv.participants?.find((p) => p.firebaseUid === cleanUid);
        const avatar = participant ? getAvatarSource(participant) : '';
        if (avatar) return avatar;
      }
      return '';
    },
    [conversations, currentUid, currentUser, teammates]
  );

  const existingUids = useMemo(() => {
    const set = new Set<string>([currentUid]);
    (activeCall?.call.participants || [])
      .filter((participant) => ['ringing', 'accepted'].includes(String(participant.status || 'ringing')))
      .forEach((participant) => set.add(participant.firebaseUid));
    remotePeers.forEach((p) => set.add(p.firebaseUid));
    return set;
  }, [activeCall, currentUid, remotePeers]);

  const inviteProjectMemberUids = useMemo(() => {
    if (inviteProjectFilter === 'all') return null;
    const project = projects.find((p) => p.projectId === inviteProjectFilter);
    if (!project) return null;
    const uids = new Set<string>();
    if (project.creatorFirebaseUid) uids.add(project.creatorFirebaseUid);
    (project.acceptedMembers || []).forEach((m) => {
      const uid = m.firebaseUid || m.firebase_uid || m.uid;
      if (uid) uids.add(uid);
    });
    const addMemberUid = (member: InviteMemberRef) => {
      const uid = typeof member === 'string'
        ? member
        : member?.firebaseUid || member?.firebase_uid || member?.uid;
      if (uid) uids.add(String(uid));
    };
    (project.sprints || []).forEach((sprint) => {
      (sprint.memberFirebaseUids || sprint.member_firebase_uids || []).forEach(addMemberUid);
      addMemberUid(sprint.assigneeFirebaseUid || sprint.assignee_firebase_uid);
    });
    const projectIds = new Set([project.projectId, project.id]);
    accessibleTasks
      .filter((task) => {
        const taskProjectId = task.projectId || task.project_id;
        return taskProjectId
          ? projectIds.has(taskProjectId)
          : task.project === project.name;
      })
      .forEach((task) => {
        addMemberUid(task.assigneeFirebaseUid || task.assignee_firebase_uid);
        (task.assigneeFirebaseUids || task.assignee_firebase_uids || []).forEach(addMemberUid);
        (task.assignees || []).forEach(addMemberUid);
        (task.sprintMembers || []).forEach(addMemberUid);
      });
    return uids;
  }, [accessibleTasks, inviteProjectFilter, projects]);

  const filteredInviteTeammates = useMemo(() => {
    const q = inviteSearch.trim().toLowerCase();
    return teammates.filter((t) => {
      if (existingUids.has(t.firebaseUid)) return false;
      if (inviteProjectMemberUids && !inviteProjectMemberUids.has(t.firebaseUid)) return false;
      return !q || t.name.toLowerCase().includes(q) || t.email.toLowerCase().includes(q);
    });
  }, [teammates, existingUids, inviteProjectMemberUids, inviteSearch]);

  const remainingSlots = Math.max(0, MAX_CALL_PARTICIPANTS - existingUids.size);

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteSelectedUids.length || inviteSending) return;
    setInviteSending(true);
    try {
      await inviteToCall(inviteSelectedUids);
      setInviteOpenCallId(null);
      setInviteSelectedUids([]);
    } finally {
      setInviteSending(false);
    }
  };

  const hasVisibleOverlay = Boolean(activeCall || incomingCall || startingCall || callError);
  const callType = activeCall?.call.callType || 'audio';
  const isVideoCall = callType === 'video';
  const isGroupCall =
    String(activeCall?.call.conversationType || '').toLowerCase() === 'group' ||
    (activeCall?.call.participants?.length || 0) > 2;
  const acceptedGroupParticipants = (activeCall?.call.participants || []).filter(
    (participant) => participant.status === 'accepted'
  );
  const visibleRemotePeers = isGroupCall
    ? remotePeers.filter(
        (peer) =>
          peer.firebaseUid !== currentUid &&
          acceptedGroupParticipants.some(
            (participant) => participant.firebaseUid === peer.firebaseUid
          )
      )
    : remotePeers.filter((peer) => peer.firebaseUid !== currentUid);

  const stageParticipants = useMemo<StageParticipant[]>(() => {
    const remoteByUid = new Map(remotePeers.map((peer) => [peer.firebaseUid, peer]));
    const list: StageParticipant[] = [];
    const seen = new Set<string>();
    const conversationId = activeCall?.call.conversationId;

    (activeCall?.call.participants || []).forEach((participant) => {
      if (!participant.firebaseUid || participant.firebaseUid === currentUid) return;
      const rawStatus = String(participant.status || 'ringing').toLowerCase();
      if (['declined', 'missed', 'ended', 'left', 'rejected'].includes(rawStatus)) return;
      seen.add(participant.firebaseUid);
      const peer = remoteByUid.get(participant.firebaseUid);
      const name = peer?.name || participant.name || 'Teammate';
      list.push({
        firebaseUid: participant.firebaseUid,
        name,
        initials: peer?.initials || participant.initials || getUserInitials(name),
        profileImage: resolveAvatar(
          participant.firebaseUid,
          peer?.profileImage || participant.profileImage,
          conversationId
        ),
        status: rawStatus === 'accepted' || Boolean(peer?.stream) ? 'accepted' : 'ringing',
        stream: peer?.stream || null,
        isMuted: peer?.isMuted ?? participant.isMuted,
        isCameraOff: peer?.isCameraOff ?? participant.isCameraOff
      });
    });

    remotePeers.forEach((peer) => {
      if (!peer.firebaseUid || peer.firebaseUid === currentUid || seen.has(peer.firebaseUid)) return;
      list.push({
        firebaseUid: peer.firebaseUid,
        name: peer.name,
        initials: peer.initials,
        profileImage: resolveAvatar(peer.firebaseUid, peer.profileImage, conversationId),
        status: 'accepted',
        stream: peer.stream,
        isMuted: peer.isMuted,
        isCameraOff: peer.isCameraOff
      });
    });

    return list;
  }, [activeCall?.call.conversationId, activeCall?.call.participants, currentUid, remotePeers, resolveAvatar]);

  const isMultiPeer = isGroupCall || remotePeers.length > 1 || stageParticipants.length > 1;
  const isRingingStatus = String(activeCall?.statusText || '').toLowerCase().includes('ring');
  const activeRemotePeer = visibleRemotePeers[0];
  const activeRemoteParticipant = activeCall?.call.participants.find(
    (participant) =>
      participant.firebaseUid &&
      participant.firebaseUid !== currentUid &&
      (!isGroupCall || participant.status === 'accepted')
  );
  const activeRemoteUid =
    activeRemotePeer?.firebaseUid ||
    activeRemoteParticipant?.firebaseUid ||
    (activeCall?.isOutgoing ? activeCall.call.calleeUid : activeCall?.call.initiatorUid) ||
    '';
  const activeRemoteName = isGroupCall
    ? activeCall?.call.conversationName ||
      activeRemotePeer?.name ||
      activeRemoteParticipant?.name ||
      'Group call'
    : activeRemotePeer?.name ||
      activeRemoteParticipant?.name ||
      (activeCall?.isOutgoing
        ? activeCall.call.calleeName || activeCall.call.conversationName
        : activeCall?.call.initiatorName || activeCall?.call.conversationName) ||
      'Connecting...';
  const activeRemoteAvatar = resolveAvatar(
    activeRemoteUid,
    activeRemotePeer?.profileImage ||
      activeRemoteParticipant?.profileImage ||
      (activeCall?.isOutgoing ? activeCall.call.calleeAvatar : activeCall?.call.initiatorAvatar),
    activeCall?.call.conversationId
  );
  const activeRemoteInitials =
    activeRemotePeer?.initials ||
    activeRemoteParticipant?.initials ||
    getUserInitials(activeRemoteName);

  const incomingCallerAvatar = incomingCall
    ? resolveAvatar(
        incomingCall.initiatorUid,
        incomingCall.initiatorAvatar,
        incomingCall.conversationId
      )
    : '';
  const incomingGroupAvatars = useMemo(() => {
    if (!incomingCall) return [];
    if (String(incomingCall.conversationType || '').toLowerCase() !== 'group') return [];
    return incomingCall.participants
      .filter((p) => p.firebaseUid && p.firebaseUid !== incomingCall.initiatorUid)
      .slice(0, 4)
      .map((p) => ({
        firebaseUid: p.firebaseUid,
        name: p.name,
        initials: p.initials || getUserInitials(p.name),
        profileImage: resolveAvatar(p.firebaseUid, p.profileImage, incomingCall.conversationId)
      }));
  }, [incomingCall, resolveAvatar]);

  const headerStackParticipants = useMemo(() => {
    if (!isMultiPeer) return [];
    return stageParticipants.slice(0, 3);
  }, [isMultiPeer, stageParticipants]);

  const participantCountLabel = isMultiPeer
    ? `${stageParticipants.length + 1} participants`
    : null;

  return (
    <div id="messages-call-root" className={cx('collab-call-portal')} hidden={!hasVisibleOverlay}>
      {hasVisibleOverlay && (
        <div className={cx('collab-call-backdrop')}>
          {/* Call Unavailable / Error Modal */}
          {callError && !activeCall && !incomingCall && !startingCall && (
            <div
              className={cx('collab-call-dialog', 'collab-call-state')}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="collab-call-error-title"
            >
              <div className={cx('collab-call-state-icon', 'is-error')} aria-hidden="true">
                <AlertCircle size={22} />
              </div>
              <div className={cx('collab-call-state-copy')}>
                <span className={cx('collab-call-kicker')}>Team Call</span>
                <h2 id="collab-call-error-title" className={cx('collab-call-title')}>
                  Call unavailable
                </h2>
                <p className={cx('collab-call-description')}>{callError}</p>
              </div>
              <div className={cx('collab-call-actions')}>
                <button
                  type="button"
                  className={cx('collab-call-secondary')}
                  onClick={dismissCallError}
                >
                  Close
                </button>
              </div>
            </div>
          )}

          {/* Outgoing Starting Modal */}
          {startingCall && !activeCall && (
            <div
              className={cx('collab-call-dialog', 'collab-call-state')}
              role="dialog"
              aria-modal="true"
              aria-labelledby="collab-call-starting-title"
            >
              {startingCall.isGroup && startingCall.participants?.length ? (
                <div className={cx('collab-call-starting-group')} aria-hidden="true">
                  <div className={cx('collab-call-starting-stack')}>
                    {startingCall.participants.slice(0, 3).map((person) => (
                      <span key={person.firebaseUid} className={cx('collab-call-stack-avatar')}>
                        <CallAvatarMedia
                          src={resolveAvatar(person.firebaseUid, person.profileImage)}
                          initials={person.initials}
                        />
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <div className={cx('collab-call-starting-visual')} aria-hidden="true">
                  <div className={cx('collab-call-spinner')} />
                  <CallAvatarMedia
                    src={startingCall.profileImage}
                    initials={startingCall.initials || getUserInitials(startingCall.conversationName)}
                  />
                  <span className={cx('collab-call-starting-badge')}>
                    {startingCall.callType === 'video' ? <Video size={13} /> : <Phone size={13} />}
                  </span>
                </div>
              )}

              <div className={cx('collab-call-state-copy')}>
                <span className={cx('collab-call-kicker')}>
                  {startingCall.callType === 'video' ? 'Video call' : 'Voice call'}
                </span>
                <h2 id="collab-call-starting-title" className={cx('collab-call-title')}>
                  Starting {startingCall.callType === 'video' ? 'video' : 'audio'} call…
                </h2>
                <p className={cx('collab-call-description')}>{startingCall.conversationName}</p>
              </div>
              <div className={cx('collab-call-actions')}>
                <button
                  type="button"
                  className={cx('collab-call-decline')}
                  onClick={hangUpCall}
                >
                  <PhoneOff size={16} aria-hidden="true" />
                  <span>Cancel</span>
                </button>
              </div>
            </div>
          )}

          {/* Incoming Ringing Modal */}
          {incomingCall && !activeCall && !startingCall && (
            <div
              className={cx('collab-call-dialog', 'collab-call-incoming')}
              role="dialog"
              aria-modal="true"
              aria-label={`Incoming ${incomingCall.callType} call from ${incomingCall.initiatorName}`}
            >
              <div className={cx('collab-call-incoming-header')}>
                <span className={cx('collab-call-incoming-kicker')}>
                  {incomingCall.callType === 'video' ? (
                    <Video size={14} aria-hidden="true" />
                  ) : (
                    <PhoneIncoming size={14} aria-hidden="true" />
                  )}
                  <span>
                    Incoming {incomingCall.callType === 'video' ? 'video' : 'voice'} call
                  </span>
                </span>
              </div>

              <div className={cx('collab-call-incoming-body')}>
                <div className={cx('collab-call-incoming-avatar')}>
                  <CallAvatarMedia
                    src={incomingCallerAvatar}
                    initials={getUserInitials(incomingCall.initiatorName)}
                  />
                </div>
                <h2 className={cx('collab-call-incoming-name')}>
                  {incomingCall.initiatorName}
                </h2>
                <p className={cx('collab-call-incoming-context')}>
                  {incomingCall.conversationName || 'Would like to connect with you'}
                  {String(incomingCall.conversationType || '').toLowerCase() === 'group' &&
                  incomingCall.participants?.length
                    ? ` · ${incomingCall.participants.length} people`
                    : ''}
                </p>
                {incomingGroupAvatars.length > 0 && (
                  <div className={cx('collab-call-incoming-group-avatars')} aria-hidden="true">
                    {incomingGroupAvatars.map((person) => (
                      <span key={person.firebaseUid} className={cx('collab-call-mini-avatar')}>
                        <CallAvatarMedia src={person.profileImage} initials={person.initials} />
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className={cx('collab-call-incoming-actions')}>
                <button
                  type="button"
                  className={cx('collab-call-decline')}
                  onClick={declineIncomingCall}
                >
                  <PhoneOff size={17} aria-hidden="true" />
                  <span>Decline</span>
                </button>
                <button
                  type="button"
                  className={cx('collab-call-accept')}
                  onClick={acceptIncomingCall}
                >
                  {incomingCall.callType === 'video' ? (
                    <Video size={17} aria-hidden="true" />
                  ) : (
                    <Phone size={17} aria-hidden="true" />
                  )}
                  <span>Accept</span>
                </button>
              </div>
            </div>
          )}

          {/* Active Call Modal (Audio & Video, Direct & Group) */}
          {activeCall && (
            <div
              className={cx(
                'collab-call-dialog',
                'collab-call-active',
                isVideoCall ? 'is-video-call' : 'is-audio-call'
              )}
              role="dialog"
              aria-modal="true"
              aria-label="Active call"
            >
              <header className={cx('collab-call-header')}>
                <div className={cx('collab-call-header-identity')}>
                  {isMultiPeer && headerStackParticipants.length > 0 ? (
                    <div className={cx('collab-call-header-stack')} aria-hidden="true">
                      {headerStackParticipants.map((participant) => (
                        <span key={participant.firebaseUid} className={cx('collab-call-header-stack-item')}>
                          <CallAvatarMedia
                            src={participant.profileImage}
                            initials={participant.initials}
                          />
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className={cx('collab-call-header-avatar')} aria-hidden="true">
                      <CallAvatarMedia
                        src={activeRemoteAvatar}
                        initials={activeRemoteInitials}
                      />
                      <span className={cx('collab-call-header-type-badge')}>
                        {isVideoCall ? <Video size={10} /> : <Phone size={10} />}
                      </span>
                    </span>
                  )}

                  <div className={cx('collab-call-details')}>
                    <strong className={cx('collab-call-name')}>{activeRemoteName}</strong>
                    <span className={cx('collab-call-status')}>
                      <span>{isVideoCall ? 'Video call' : 'Voice call'}</span>
                      <span aria-hidden="true">·</span>
                      <span>{activeCall.statusText}</span>
                      {participantCountLabel && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{participantCountLabel}</span>
                        </>
                      )}
                    </span>
                  </div>
                </div>

                {activeCall.startedAtMs ? (
                  <span className={cx('collab-call-duration')}>
                    {formatCallDuration(activeCall.elapsedSeconds)}
                  </span>
                ) : (
                  <span className={cx('collab-call-header-state')}>
                    {isRingingStatus ? 'Ringing…' : 'Connecting…'}
                  </span>
                )}
              </header>

              {callError && (
                <div
                  role="alert"
                  className={cx('collab-call-inline-error')}
                >
                  <AlertCircle size={15} aria-hidden="true" />
                  <span>{callError}</span>
                  <button
                    type="button"
                    className={cx('collab-call-inline-error-close')}
                    aria-label="Dismiss error"
                    onClick={dismissCallError}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              )}

              <div className={cx('collab-call-stage', isVideoCall ? 'is-video' : 'is-audio')}>
                {isVideoCall ? (
                  isMultiPeer ? (
                    <div className={cx('collab-call-participants', 'is-video')}>
                      <div className={cx('collab-call-participant-tile')}>
                        {!activeCall.isCameraOff && localStream ? (
                          <StreamVideo
                            stream={localStream}
                            muted
                            className={cx('collab-call-participant-video')}
                          />
                        ) : (
                          <div className={cx('collab-call-participant-avatar')}>
                            <CallAvatarMedia
                              src={getAvatarSource(currentUser)}
                              initials={getUserInitials(currentUser.name)}
                            />
                          </div>
                        )}
                        <div className={cx('collab-call-tile-scrim')}>
                          <span className={cx('collab-call-participant-name')}>
                            {currentUser.name} (You)
                          </span>
                          {activeCall.isMuted && (
                            <span className={cx('collab-call-tile-status')}>Muted</span>
                          )}
                        </div>
                      </div>

                      {stageParticipants.map((participant) => {
                        const hasVideo =
                          Boolean(participant.stream?.getVideoTracks().some((t) => t.enabled)) &&
                          !participant.isCameraOff;
                        return (
                          <div key={participant.firebaseUid} className={cx('collab-call-participant-tile')}>
                            {hasVideo && participant.stream ? (
                              <StreamVideo
                                stream={participant.stream}
                                className={cx('collab-call-participant-video')}
                              />
                            ) : (
                              <>
                                <StreamAudio stream={participant.stream} />
                                <div
                                  className={cx(
                                    'collab-call-participant-avatar',
                                    participant.status === 'ringing' && 'is-ringing'
                                  )}
                                >
                                  <CallAvatarMedia
                                    src={participant.profileImage}
                                    initials={participant.initials}
                                  />
                                </div>
                              </>
                            )}
                            <div className={cx('collab-call-tile-scrim')}>
                              <span className={cx('collab-call-participant-name')}>
                                {participant.name}
                              </span>
                              {participant.status === 'ringing' ? (
                                <span className={cx('collab-call-tile-status')}>Ringing…</span>
                              ) : !participant.stream ? (
                                <span className={cx('collab-call-tile-status')}>Connecting…</span>
                              ) : participant.isMuted ? (
                                <span className={cx('collab-call-tile-status')}>Muted</span>
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <>
                      <div className={cx('collab-call-remote')}>
                        {visibleRemotePeers[0]?.stream &&
                        visibleRemotePeers[0].stream.getVideoTracks().some((t) => t.enabled) &&
                        !visibleRemotePeers[0].isCameraOff ? (
                          <StreamVideo stream={visibleRemotePeers[0].stream} />
                        ) : (
                          <>
                            <StreamAudio stream={visibleRemotePeers[0]?.stream || null} />
                            <div className={cx('collab-call-video-placeholder')}>
                              <div
                                className={cx(
                                  'collab-call-video-avatar',
                                  isRingingStatus && 'is-ringing'
                                )}
                              >
                                <CallAvatarMedia
                                  src={activeRemoteAvatar}
                                  initials={activeRemoteInitials}
                                />
                              </div>
                              <strong className={cx('collab-call-placeholder-name')}>
                                {activeRemoteName}
                              </strong>
                              <span className={cx('collab-call-ring-sublabel')}>
                                {isRingingStatus
                                  ? 'Ringing…'
                                  : visibleRemotePeers[0]?.stream
                                    ? 'Camera off'
                                    : 'Connecting…'}
                              </span>
                            </div>
                          </>
                        )}
                      </div>

                      <div className={cx('collab-call-local')} hidden={activeCall.isCameraOff}>
                        <StreamVideo stream={localStream} muted />
                        <span className={cx('collab-call-local-label')}>You</span>
                      </div>
                    </>
                  )
                ) : (
                  <div
                    className={cx(
                      'collab-call-participants',
                      'is-audio',
                      isMultiPeer && stageParticipants.length > 0 && 'is-group-grid'
                    )}
                  >
                    {isMultiPeer && stageParticipants.length > 0 ? (
                      stageParticipants.map((participant) => (
                        <div key={participant.firebaseUid} className={cx('collab-call-audio-card')}>
                          <StreamAudio stream={participant.stream} />
                          <div
                            className={cx(
                              'collab-call-audio-avatar',
                              participant.status === 'ringing' && 'is-ringing'
                            )}
                          >
                            <CallAvatarMedia
                              src={participant.profileImage}
                              initials={participant.initials}
                            />
                          </div>
                          <span className={cx('collab-call-participant-name')}>{participant.name}</span>
                          <span className={cx('collab-call-participant-state')}>
                            {participant.status === 'ringing'
                              ? 'Ringing…'
                              : !participant.stream
                                ? 'Connecting…'
                                : participant.isMuted
                                  ? 'Muted'
                                  : 'In call'}
                          </span>
                        </div>
                      ))
                    ) : visibleRemotePeers.length > 0 ? (
                      visibleRemotePeers.map((peer: RemotePeerMedia) => (
                        <div key={peer.firebaseUid} className={cx('collab-call-audio-participant')}>
                          <StreamAudio stream={peer.stream} />
                          <div className={cx('collab-call-avatar')}>
                            <CallAvatarMedia
                              src={resolveAvatar(
                                peer.firebaseUid,
                                peer.profileImage,
                                activeCall.call.conversationId
                              )}
                              initials={peer.initials}
                            />
                          </div>
                          <span className={cx('collab-call-audio-name')}>{peer.name}</span>
                          <span className={cx('collab-call-participant-state')}>
                            {peer.isMuted ? 'Muted' : 'Audio connected'}
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className={cx('collab-call-audio-participant')}>
                        <div
                          className={cx(
                            'collab-call-avatar',
                            isRingingStatus && 'is-ringing'
                          )}
                        >
                          <CallAvatarMedia
                            src={activeRemoteAvatar}
                            initials={activeRemoteInitials}
                          />
                        </div>
                        <span className={cx('collab-call-audio-name')}>{activeRemoteName}</span>
                        <span className={cx('collab-call-participant-state')}>
                          {isRingingStatus ? 'Ringing…' : activeCall.statusText}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <footer className={cx('collab-call-controls')}>
                <button
                  type="button"
                  className={cx('collab-call-control', activeCall.isMuted && 'is-active')}
                  aria-label={activeCall.isMuted ? 'Unmute microphone' : 'Mute microphone'}
                  title={activeCall.isMuted ? 'Unmute' : 'Mute'}
                  onClick={toggleMute}
                >
                  {activeCall.isMuted ? (
                    <MicOff size={18} aria-hidden="true" />
                  ) : (
                    <Mic size={18} aria-hidden="true" />
                  )}
                  <span className={cx('collab-call-control-label')}>
                    {activeCall.isMuted ? 'Unmute' : 'Mute'}
                  </span>
                </button>

                {isVideoCall && (
                  <button
                    type="button"
                    className={cx('collab-call-control', activeCall.isCameraOff && 'is-active')}
                    aria-label={activeCall.isCameraOff ? 'Turn camera on' : 'Turn camera off'}
                    title={activeCall.isCameraOff ? 'Camera on' : 'Camera off'}
                    onClick={toggleCamera}
                  >
                    {activeCall.isCameraOff ? (
                      <VideoOff size={18} aria-hidden="true" />
                    ) : (
                      <Video size={18} aria-hidden="true" />
                    )}
                    <span className={cx('collab-call-control-label')}>
                      {activeCall.isCameraOff ? 'Camera off' : 'Camera'}
                    </span>
                  </button>
                )}

                {activeCall.canInvite && remainingSlots > 0 && (
                  <button
                    type="button"
                    className={cx('collab-call-control')}
                    aria-label="Add people to call"
                    title="Add people to call"
                    onClick={() => {
                      setInviteSelectedUids([]);
                      setInviteSearch('');
                      setInviteProjectFilter(activeCall.call.projectId || 'all');
                      setInviteOpenCallId(activeCall.call.callId);
                    }}
                  >
                    <UserPlus size={18} aria-hidden="true" />
                    <span className={cx('collab-call-control-label')}>Add</span>
                  </button>
                )}

                <button
                  type="button"
                  className={cx('collab-call-hangup')}
                  aria-label="End call"
                  title="End call"
                  onClick={hangUpCall}
                >
                  <PhoneOff size={18} aria-hidden="true" />
                  <span className={cx('collab-call-control-label')}>End call</span>
                </button>
              </footer>
            </div>
          )}

          {/* Call Invite Modal (Add people to call, max 4 total) */}
          {inviteOpen && activeCall && (
            <div
              className={cx('collab-call-invite-backdrop')}
              onClick={() => {
                if (!inviteSending) setInviteOpenCallId(null);
              }}
            >
              <form
                className={cx('collab-call-invite-modal')}
                onClick={(e) => e.stopPropagation()}
                onSubmit={handleInviteSubmit}
              >
                <div className={cx('collab-call-invite-header')}>
                  <div>
                    <span className={cx('collab-call-kicker')}>Active Call</span>
                    <h2>Add people to call</h2>
                  </div>
                  <div className={cx('collab-call-invite-header-right')}>
                    <span className={cx('collab-call-invite-count')}>
                      {inviteSelectedUids.length}/{remainingSlots} selected
                    </span>
                    <button
                      type="button"
                      className={cx('collab-call-invite-close')}
                      aria-label="Cancel add people"
                      onClick={() => setInviteOpenCallId(null)}
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {projects.length > 0 && (
                  <div className={cx('collab-call-invite-field')}>
                    <label htmlFor="call-invite-project-select">Filter by project</label>
                    <select
                      id="call-invite-project-select"
                      className={cx('collab-call-invite-select')}
                      value={inviteProjectFilter}
                      onChange={(e) => setInviteProjectFilter(e.target.value)}
                    >
                      <option value="all">All workspace teammates</option>
                      {projects.map((p) => (
                        <option key={p.projectId} value={p.projectId}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <label className={cx('collab-call-invite-search')}>
                  <Search size={16} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder="Search teammates..."
                    value={inviteSearch}
                    onChange={(e) => setInviteSearch(e.target.value)}
                  />
                </label>

                <div className={cx('collab-call-invite-list')}>
                  {!filteredInviteTeammates.length ? (
                    <p className={cx('collab-call-invite-empty')}>
                      No eligible teammates available to invite.
                    </p>
                  ) : (
                    filteredInviteTeammates.map((mate) => {
                      const selected = inviteSelectedUids.includes(mate.firebaseUid);
                      const disabled = !selected && inviteSelectedUids.length >= remainingSlots;
                      const avatarSource = getAvatarSource({ profileImage: mate.profileImage });
                      return (
                        <label
                          key={mate.firebaseUid}
                          className={cx('collab-call-invite-row', selected && 'is-selected')}
                        >
                          <span className={cx('collab-call-invite-avatar')}>
                            <CallAvatarMedia src={avatarSource} initials={mate.initials} />
                          </span>
                          <span className={cx('collab-call-invite-person')}>
                            <strong>{mate.name}</strong>
                            <small>{mate.isOnline ? 'Online' : mate.role}</small>
                          </span>
                          <input
                            type="checkbox"
                            checked={selected}
                            disabled={disabled}
                            onChange={() =>
                              setInviteSelectedUids((prev) =>
                                prev.includes(mate.firebaseUid)
                                  ? prev.filter((id) => id !== mate.firebaseUid)
                                  : prev.length < remainingSlots
                                    ? [...prev, mate.firebaseUid]
                                    : prev
                              )
                            }
                          />
                        </label>
                      );
                    })
                  )}
                </div>

                <div className={cx('collab-call-invite-footer')}>
                  <span className={cx('collab-call-invite-note')}>
                    Up to {MAX_CALL_PARTICIPANTS} participants total
                  </span>
                  <div className={cx('collab-call-invite-footer-actions')}>
                    <button
                      type="button"
                      className={cx('collab-call-invite-cancel-btn')}
                      disabled={inviteSending}
                      onClick={() => setInviteOpenCallId(null)}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className={cx('collab-call-invite-submit')}
                      disabled={!inviteSelectedUids.length || inviteSending}
                    >
                      {inviteSending ? 'Inviting…' : 'Invite'}
                    </button>
                  </div>
                </div>
              </form>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default CallOverlay;

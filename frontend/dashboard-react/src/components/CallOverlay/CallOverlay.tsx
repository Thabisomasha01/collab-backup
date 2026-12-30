import React, { useCallback, useMemo, useState } from 'react';
import {
  AlertCircle,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Search,
  Video,
  X
} from 'lucide-react';
import { getAvatarSource, getUserInitials, useDashboard } from '../../context/DashboardContext';
import { useMessagesCall } from '../../context/messagesCallShared';
import { createClassNames } from '../../utils/cx';
import { CallModeRenderer } from './CallModeRenderer';
import type { StreamCallMediaState } from './StreamCallRoom';
import styles from './CallOverlay.module.css';

const cx = createClassNames(styles);

const MAX_CALL_PARTICIPANTS = 4;

type InviteMemberRef =
  | string
  | { firebaseUid?: string; firebase_uid?: string; uid?: string }
  | null
  | undefined;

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

export const CallOverlay: React.FC = () => {
  const { currentUser, firebaseUser, projects, accessibleTasks } = useDashboard();
  const {
    activeCall,
    incomingCall,
    startingCall,
    callError,
    dismissCallError,
    teammates,
    conversations,
    acceptIncomingCall,
    declineIncomingCall,
    hangUpCall,
    inviteToCall
  } = useMessagesCall();

  const [inviteOpenCallId, setInviteOpenCallId] = useState<string | null>(null);
  const [inviteProjectFilter, setInviteProjectFilter] = useState('all');
  const [inviteSearch, setInviteSearch] = useState('');
  const [inviteSelectedUids, setInviteSelectedUids] = useState<string[]>([]);
  const [inviteSending, setInviteSending] = useState(false);
  const [mediaState, setMediaState] = useState<StreamCallMediaState | null>(null);

  const handleMediaStateChange = useCallback((next: StreamCallMediaState) => {
    setMediaState((prev) =>
      prev &&
      prev.callId === next.callId &&
      prev.callingState === next.callingState &&
      prev.hasRemoteParticipant === next.hasRemoteParticipant &&
      prev.remoteCount === next.remoteCount
        ? prev
        : next
    );
  }, []);

  const currentUid = firebaseUser?.uid || currentUser?.uid || '';
  const activeCallId = activeCall?.call.callId || null;
  const activeCallIsTerminal = Boolean(
    activeCall && (
      ['ended', 'missed', 'declined'].includes(activeCall.call.status)
    )
  );
  const inviteOpen = Boolean(activeCallId && !activeCallIsTerminal && inviteOpenCallId === activeCallId);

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
    return set;
  }, [activeCall, currentUid]);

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
  const allVisibleInviteTeammatesSelected =
    filteredInviteTeammates.length > 0 &&
    filteredInviteTeammates
      .filter((mate) => inviteSelectedUids.length < remainingSlots || inviteSelectedUids.includes(mate.firebaseUid))
      .every((mate) => inviteSelectedUids.includes(mate.firebaseUid));

  const toggleVisibleInviteTeammates = () => {
    setInviteSelectedUids((previous) => {
      if (allVisibleInviteTeammatesSelected) {
        return previous.filter((uid) =>
          !filteredInviteTeammates.some((mate) => mate.firebaseUid === uid)
        );
      }

      const selected = new Set(previous);
      for (const mate of filteredInviteTeammates) {
        if (selected.size >= remainingSlots) break;
        selected.add(mate.firebaseUid);
      }
      return Array.from(selected);
    });
  };

  const resolveInviteProjectId = useCallback((): string | null => {
    if (inviteProjectFilter !== 'all') return inviteProjectFilter;
    if (activeCall?.call.projectId) return activeCall.call.projectId;
    const convProjectId = activeCall?.call.conversationId
      ? conversations.find((c) => c.id === activeCall.call.conversationId)?.projectId
      : null;
    if (convProjectId) return convProjectId;
    const selectedSet = new Set(inviteSelectedUids);
    const matchingProject = projects.find((project) => {
      const memberUids = new Set<string>();
      if (project.creatorFirebaseUid) memberUids.add(project.creatorFirebaseUid);
      (project.acceptedMembers || []).forEach((m) => {
        const uid = m.firebaseUid || m.firebase_uid || m.uid;
        if (uid) memberUids.add(uid);
      });
      if (currentUid && !memberUids.has(currentUid)) return false;
      return Array.from(selectedSet).every((uid) => memberUids.has(uid));
    });
    return matchingProject?.projectId || null;
  }, [activeCall?.call.conversationId, activeCall?.call.projectId, conversations, currentUid, inviteProjectFilter, inviteSelectedUids, projects]);

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteSelectedUids.length || inviteSending) return;
    setInviteSending(true);
    try {
      await inviteToCall(inviteSelectedUids, resolveInviteProjectId());
      setInviteOpenCallId(null);
      setInviteSelectedUids([]);
    } finally {
      setInviteSending(false);
    }
  };

  const hasVisibleOverlay = Boolean(
    (activeCall && !activeCallIsTerminal) || incomingCall || startingCall || callError
  );
  const callType = activeCall?.call.callType || 'audio';
  const isVideoCall = callType === 'video';
  const isGroupCall =
    String(activeCall?.call.conversationType || '').toLowerCase() === 'group' ||
    (activeCall?.call.participants?.length || 0) > 2;
  const activeCallStatus = activeCall?.call.status;
  const activeCallOtherParticipants = (activeCall?.call.participants || []).filter(
    (participant) => participant.firebaseUid !== currentUid
  );
  const activeCallHasRingingParticipant =
    activeCallOtherParticipants.length > 0
      ? activeCallOtherParticipants.some((participant) => participant.status === 'ringing')
      : activeCallStatus === 'ringing';
  const isRingingStatus = Boolean(
    activeCall?.isOutgoing &&
      activeCallStatus === 'ringing' &&
      activeCallHasRingingParticipant
  );
  const shouldMountCallMedia = Boolean(
    activeCall && (
      activeCall.isOutgoing ||
      ['accepted', 'active'].includes(activeCall.call.status)
    )
  );
  const activeMediaState =
    mediaState && mediaState.callId === activeCallId ? mediaState : null;
  const isCallAccepted = ['accepted', 'active'].includes(activeCallStatus || '');
  const isMediaConnected = Boolean(
    isCallAccepted && (
      activeCallStatus === 'active' ||
      (activeMediaState?.callingState === 'joined' && activeMediaState.hasRemoteParticipant) ||
      activeMediaState?.callingState === 'unavailable'
    )
  );
  const activeCallStatusText = isRingingStatus
    ? 'Ringing…'
    : activeMediaState?.callingState === 'reconnecting'
      ? 'Reconnecting…'
      : isMediaConnected
        ? 'Connected'
        : isCallAccepted
          ? (activeMediaState?.callingState === 'joined' ? 'Connecting audio…' : 'Connecting…')
          : !isRingingStatus && String(activeCall?.statusText || '').toLowerCase().includes('ring')
            ? 'Connecting…'
            : activeCall?.statusText || 'Connecting…';
  const canCurrentUserInvite = Boolean(
    activeCall &&
      activeCall.canInvite &&
      remainingSlots > 0
  );
  const activeRemoteParticipant = activeCall?.call.participants.find(
    (participant) =>
      participant.firebaseUid &&
      participant.firebaseUid !== currentUid &&
      (!isGroupCall || participant.status === 'accepted')
  );
  const activeRemoteUid =
    activeRemoteParticipant?.firebaseUid ||
    (activeCall?.isOutgoing ? activeCall.call.calleeUid : activeCall?.call.initiatorUid) ||
    '';
  const activeRemoteName = isGroupCall
    ? activeCall?.call.conversationName ||
      activeRemoteParticipant?.name ||
      'Group call'
    : activeRemoteParticipant?.name ||
      (activeCall?.isOutgoing
        ? activeCall.call.calleeName || activeCall.call.conversationName
        : activeCall?.call.initiatorName || activeCall?.call.conversationName) ||
      'Connecting...';
  const activeRemoteAvatar = resolveAvatar(
    activeRemoteUid,
    activeRemoteParticipant?.profileImage ||
      (activeCall?.isOutgoing ? activeCall.call.calleeAvatar : activeCall?.call.initiatorAvatar),
    activeCall?.call.conversationId
  );
  const activeRemoteInitials = activeRemoteParticipant?.initials || getUserInitials(activeRemoteName);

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
    if (!isGroupCall) return [];
    return (activeCall?.call.participants || [])
      .filter((participant) => participant.firebaseUid !== currentUid && ['ringing', 'accepted'].includes(String(participant.status || 'ringing')))
      .slice(0, 3)
      .map((participant) => ({
        ...participant,
        profileImage: resolveAvatar(participant.firebaseUid, participant.profileImage, activeCall?.call.conversationId)
      }));
  }, [activeCall?.call.conversationId, activeCall?.call.participants, currentUid, isGroupCall, resolveAvatar]);

  const participantCountLabel = isGroupCall
    ? `${(activeCall?.call.participants || []).filter((participant) => ['ringing', 'accepted'].includes(String(participant.status || 'ringing'))).length} participants`
    : null;

  return (
    <div id="messages-call-root" className={cx('collab-call-portal')} hidden={!hasVisibleOverlay}>
      {hasVisibleOverlay && (
        <div className={cx('collab-call-backdrop')}>
          {/* Call Unavailable / Error Modal */}
          {callError && (!activeCall || activeCallIsTerminal) && !incomingCall && !startingCall && (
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
          {startingCall && (!activeCall || activeCallIsTerminal) && (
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
          {incomingCall && (!activeCall || activeCallIsTerminal) && !startingCall && (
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
          {activeCall && !activeCallIsTerminal && (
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
                  {isGroupCall && headerStackParticipants.length > 0 ? (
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
                      <span>{activeCallStatusText}</span>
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

              {shouldMountCallMedia && (
                <CallModeRenderer
                  roomName={activeCall.call.callId}
                  callType={callType}
                  isOutgoing={activeCall.isOutgoing}
                  isRinging={isRingingStatus}
                  isGroupCall={isGroupCall}
                  remoteName={activeRemoteName}
                  remoteAvatar={activeRemoteAvatar}
                  remoteInitials={activeRemoteInitials}
                  groupAvatars={headerStackParticipants}
                  statusText={activeCallStatusText || (isRingingStatus ? 'Ringing…' : 'Connecting…')}
                  currentUid={currentUid}
                  participants={activeCall.call.participants}
                  canInvite={canCurrentUserInvite}
                  onEndCall={hangUpCall}
                  onMediaStateChange={handleMediaStateChange}
                  onOpenInvite={() => {
                    setInviteSelectedUids([]);
                    setInviteSearch('');
                    const convProjectId = conversations.find(
                      (c) => c.id === activeCall.call.conversationId
                    )?.projectId;
                    const sharedProject = !activeCall.call.projectId && !convProjectId
                      ? projects.find((project) => {
                          const memberUids = new Set<string>();
                          if (project.creatorFirebaseUid) memberUids.add(project.creatorFirebaseUid);
                          (project.acceptedMembers || []).forEach((m) => {
                            const uid = m.firebaseUid || m.firebase_uid || m.uid;
                            if (uid) memberUids.add(uid);
                          });
                          return activeCall.call.participants.every(
                            (p) => !p.firebaseUid || memberUids.has(p.firebaseUid)
                          );
                        })
                      : null;
                    setInviteProjectFilter(
                      activeCall.call.projectId || convProjectId || sharedProject?.projectId || 'all'
                    );
                    setInviteOpenCallId(activeCall.call.callId);
                  }}
                />
              )}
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
                className={cx('modal', 'messages-create-modal', 'messages-channel-create-modal', 'collab-call-invite-modal')}
                onClick={(e) => e.stopPropagation()}
                onSubmit={handleInviteSubmit}
              >
                <div className="messages-create-header">
                  <div>
                    <span className="messages-create-eyebrow">Active Call</span>
                    <h2>Add people to call</h2>
                    <p className="modal-copy">Invite teammates to join this call.</p>
                  </div>
                  <button
                    type="button"
                    className="close-modal"
                    aria-label="Cancel add people"
                    disabled={inviteSending}
                    onClick={() => setInviteOpenCallId(null)}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>

                {projects.length > 0 && (
                  <label className="messages-create-label" htmlFor="call-invite-project-select">
                    <span>Filter by project</span>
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
                  </label>
                )}

                <section className="messages-create-member-picker" aria-label="Choose teammates">
                  <div className="messages-create-member-heading">
                    <div className="messages-create-member-heading-copy">
                      <strong>Members</strong>
                      <span>Add people to this call</span>
                    </div>
                    <div className="messages-create-member-actions">
                      {filteredInviteTeammates.length > 0 && (
                        <button
                          type="button"
                          className="messages-create-member-select-all"
                          onClick={toggleVisibleInviteTeammates}
                        >
                          {allVisibleInviteTeammatesSelected ? 'Clear visible' : 'Select all'}
                        </button>
                      )}
                      <span className="messages-create-member-count">
                        {inviteSelectedUids.length}/{remainingSlots} selected
                      </span>
                    </div>
                  </div>

                  <label className={cx('collab-call-invite-search')}>
                    <Search size={16} aria-hidden="true" />
                    <input
                      type="search"
                      aria-label="Search teammates"
                      placeholder="Search teammates"
                      value={inviteSearch}
                      onChange={(e) => setInviteSearch(e.target.value)}
                    />
                  </label>

                  <div className="messages-member-list collab-call-invite-list">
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
                            className={cx('messages-member-option', 'collab-call-invite-row', selected && 'is-selected')}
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
                </section>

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
                      className={cx('primary-button', 'messages-create-submit', 'collab-call-invite-submit')}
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

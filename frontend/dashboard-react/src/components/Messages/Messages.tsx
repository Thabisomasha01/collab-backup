import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Copy, Search, SmilePlus, X } from 'lucide-react';
import { getAvatarSource, getUserInitials, useDashboard } from '../../context/DashboardContext';
import { MissedCallIcon } from '../../utils/icons';
import {
  type NormalizedCallRecord,
  type TeammateRecord,
  useMessagesCall
} from '../../context/messagesCallShared';
import type { ChatAttachment, ChatMessage, Conversation } from '../../types/dashboard';
import { createClassNames } from '../../utils/cx';
import { FileTypeIcon, formatFileSize } from '../../utils/fileIcons';
import { PersonAvatar } from '../ProjectBoard/PersonAvatar';
import { ChannelMessageRow } from './rows/ChannelMessageRow';
import { DirectMessageRow } from './rows/DirectMessageRow';
import { GroupMessageRow } from './rows/GroupMessageRow';
import styles from './Messages.module.css';

const cx = createClassNames(styles);

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '🎉', '🙏', '🔥', '👏', '✅', '👀'];
const WAVEFORM_BAR_COUNT = 40;
const MAX_TOTAL_ATTACHMENT_BYTES = 200 * 1024 * 1024;
const MAX_CONVERSATION_MEMBERS = 50;
const VOICE_PLAYBACK_SPEEDS = [1, 1.5, 2] as const;

type TimelineEntry =
  | { kind: 'message'; id: string; timestampMs: number; message: ChatMessage }
  | { kind: 'call'; id: string; timestampMs: number; call: NormalizedCallRecord }
  | { kind: 'date'; id: string; label: string };

interface VoiceNotePlayerProps {
  src: string;
  durationSeconds?: number;
  waveformPeaks?: number[];
}

function formatClockSeconds(rawSeconds = 0): string {
  const safe = Math.max(0, Math.round(Number(rawSeconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function formatMessageTime(iso?: string | null, options?: { hour12?: boolean }): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...options });
}

function formatLastSeen(iso?: string | null): string {
  if (!iso) return 'Offline';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Offline';
  const diffMs = Date.now() - date.getTime();
  if (diffMs < 60_000) return 'Last seen just now';
  if (diffMs < 3600_000) return `Last seen ${Math.max(1, Math.floor(diffMs / 60_000))}m ago`;
  if (diffMs < 86_400_000) {
    return `Last seen today at ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }
  return `Last seen ${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

function formatConversationDate(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}.${month}.${date.getFullYear()}`;
}

function normalizePeaks(peaks?: number[]): number[] {
  const out: number[] = [];
  if (Array.isArray(peaks) && peaks.length) {
    for (let i = 0; i < WAVEFORM_BAR_COUNT; i++) {
      const idx = Math.floor((i / WAVEFORM_BAR_COUNT) * peaks.length);
      const val = Number(peaks[idx]);
      const percentage = Number.isFinite(val) ? (val <= 1 ? val * 100 : val) : 36;
      out.push(Math.max(16, Math.min(100, percentage)));
    }
    return out;
  }
  for (let i = 0; i < WAVEFORM_BAR_COUNT; i++) {
    out.push(24 + ((i * 19 + 11) % 62));
  }
  return out;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Unable to encode recorded audio'));
    reader.readAsDataURL(blob);
  });
}

const GROUP_AVATAR_COLOR = '#74C4E8';

const VoiceNotePlayer: React.FC<VoiceNotePlayerProps> = ({
  src,
  durationSeconds = 0,
  waveformPeaks
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const boostReadyRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [measuredDuration, setMeasuredDuration] = useState<number | null>(null);
  const [speedIdx, setSpeedIdx] = useState(0);

  const peaks = useMemo(() => normalizePeaks(waveformPeaks), [waveformPeaks]);
  const playbackRate = VOICE_PLAYBACK_SPEEDS[speedIdx];
  const displayDuration = measuredDuration && measuredDuration > 0
    ? measuredDuration
    : durationSeconds || 0;

  useEffect(() => {
    return () => {
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
  }, []);

  const ensureBoostChain = useCallback(() => {
    if (boostReadyRef.current || !audioRef.current) return;
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(audioRef.current);
      const gain = ctx.createGain();
      gain.gain.value = 2;
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.ratio.value = 4;
      source.connect(gain);
      gain.connect(compressor);
      compressor.connect(ctx.destination);
      audioCtxRef.current = ctx;
      boostReadyRef.current = true;
    } catch {
      // Fall back to direct element playback
    }
  }, []);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      audio.pause();
      return;
    }
    ensureBoostChain();
    if (audioCtxRef.current?.state === 'suspended') {
      await audioCtxRef.current.resume().catch(() => {});
    }
    audio.playbackRate = playbackRate;
    await audio.play().catch(() => {});
  };

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % VOICE_PLAYBACK_SPEEDS.length;
    setSpeedIdx(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = VOICE_PLAYBACK_SPEEDS[nextIdx];
    }
  };

  const effectiveDuration = displayDuration || 1;
  const progress = Math.min(1, Math.max(0, currentTime / Math.max(0.1, effectiveDuration)));
  const playedBars = Math.round(progress * peaks.length);

  const seekToRatio = (ratio: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : effectiveDuration;
    const target = Math.max(0, Math.min(dur, ratio * dur));
    audio.currentTime = target;
    setCurrentTime(target);
  };

  return (
    <div className={cx('messages-voice-note-player', isPlaying && 'is-playing')}>
      <audio
        ref={audioRef}
        className={cx('messages-voice-note-audio')}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setMeasuredDuration(d);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          setCurrentTime(0);
        }}
      />
      <button
        type="button"
        className={cx('messages-voice-play')}
        aria-label={isPlaying ? 'Pause voice note' : 'Play voice note'}
        onClick={togglePlay}
      >
        {isPlaying ? (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="6" y="5" width="4" height="14" rx="1" />
            <rect x="14" y="5" width="4" height="14" rx="1" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <polygon points="7 5 19 12 7 19 7 5" />
          </svg>
        )}
      </button>

      <div className={cx('messages-voice-note-visualizer')}>
        <div
          className={cx('messages-voice-waveform')}
          role="slider"
          tabIndex={0}
          aria-label="Voice note progress"
          aria-valuemin={0}
          aria-valuemax={Math.round(effectiveDuration)}
          aria-valuenow={Math.round(currentTime)}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.width > 0) {
              seekToRatio((e.clientX - rect.left) / rect.width);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              seekToRatio(progress + 0.1);
            } else if (e.key === 'ArrowLeft') {
              e.preventDefault();
              seekToRatio(progress - 0.1);
            }
          }}
        >
          {peaks.map((heightPct, idx) => (
            <span
              key={idx}
              className={cx('messages-waveform-bar', idx < playedBars && 'is-played')}
              style={{ '--bar-height': `${heightPct}%` } as React.CSSProperties}
            />
          ))}
        </div>
        <span className={cx('messages-voice-time')}>
          {formatClockSeconds(isPlaying || currentTime > 0 ? currentTime : displayDuration)}
        </span>
      </div>

      <button
        type="button"
        className={cx('messages-voice-speed')}
        aria-label={`Playback speed ${playbackRate}x`}
        onClick={cycleSpeed}
      >
        {playbackRate}x
      </button>
    </div>
  );
};

export const Messages: React.FC = () => {
  const {
    currentUser,
    firebaseUser,
    projects,
    activeProject,
    accessibleTasks,
    pendingMessageContext,
    clearPendingMessageContext,
    setActiveModal,
    openTaskDetails,
    showDashboardToast,
    refreshAllDashboardData
  } = useDashboard();

  const {
    conversations,
    teammates,
    activeConversationId,
    activeConversation,
    messages,
    callHistory,
    hasOlderMessages,
    loadingConversations,
    loadingMessages,
    loadingOlderMessages,
    messagesError,
    presenceMap,
    selectConversation,
    loadOlderMessages,
    sendMessage,
    editMessage,
    toggleReaction,
    togglePinMessage,
    toggleDecisionMessage,
    deleteMessage,
    forwardMessage,
    createConversation,
    clearConversation,
    deleteConversation,
    deleteChannel,
    addConversationMembers,
    catchUpConversation,
    restorePendingCatchUpSummary,
    activeCall,
    startCall,
    shareCatchUpSummary,
    joinOngoingCall
  } = useMessagesCall();

  const currentUid = firebaseUser?.uid || currentUser?.uid || '';
  const isActiveChannel = String(activeConversation?.type || '').toLowerCase() === 'channel';
  const isActiveGroup = String(activeConversation?.type || '').toLowerCase() === 'group';
  const canDeleteActiveChannel =
    isActiveChannel && activeConversation?.createdByFirebaseUid === currentUid;

  // Composer & context state
  const [composerText, setComposerText] = useState('');
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([]);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [composerEmojiOpen, setComposerEmojiOpen] = useState(false);

  // Voice recording state
  const [isRecording, setIsRecording] = useState(false);
  const [isPausedRecording, setIsPausedRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [recordingWaveBars, setRecordingWaveBars] = useState<number[]>(() =>
    Array.from({ length: WAVEFORM_BAR_COUNT }, () => 18)
  );

  // Menus & highlight state
  const [openMessageMenuId, setOpenMessageMenuId] = useState<string | null>(null);
  const [openMessageMenuUpId, setOpenMessageMenuUpId] = useState<string | null>(null);
  const [openMessageEmojiId, setOpenMessageEmojiId] = useState<string | null>(null);
  const [openMessageEmojiRightId, setOpenMessageEmojiRightId] = useState<string | null>(null);
  const [openMessageEmojiMaxWidth, setOpenMessageEmojiMaxWidth] = useState<number | null>(null);
  const [reactionDetails, setReactionDetails] = useState<{ messageId: string; emoji: string } | null>(null);
  const [reactionDetailsAddOpen, setReactionDetailsAddOpen] = useState(false);
  const [reactionDetailsPosition, setReactionDetailsPosition] = useState<{ top: number; left: number } | null>(null);
  const [reactionDetailsAnchor, setReactionDetailsAnchor] = useState<{
    top: number;
    right: number;
    bottom: number;
    left: number;
  } | null>(null);
  const [threadActionsOpen, setThreadActionsOpen] = useState(false);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);

  // Modals state
  const [createModalType, setCreateModalType] = useState<'channel' | 'group' | 'direct' | null>(null);
  const [createName, setCreateName] = useState('');
  const [createProjectId, setCreateProjectId] = useState('');
  const [createLinkedTaskId, setCreateLinkedTaskId] = useState('');
  const [createSelectedUids, setCreateSelectedUids] = useState<string[]>([]);
  const [createMemberSearch, setCreateMemberSearch] = useState('');
  const [creatingConv, setCreatingConv] = useState(false);
  const [addChannelMembersOpen, setAddChannelMembersOpen] = useState(false);
  const [channelMemberSearch, setChannelMemberSearch] = useState('');
  const [selectedChannelMemberUids, setSelectedChannelMemberUids] = useState<string[]>([]);
  const [addingChannelMembers, setAddingChannelMembers] = useState(false);

  const groupProject = useMemo(
    () => projects.find((project) => project.projectId === createProjectId),
    [projects, createProjectId]
  );
  const groupProjectMemberUids = useMemo(
    () => new Set([
      groupProject?.creatorFirebaseUid,
      ...(groupProject?.acceptedMembers || []).map(
        (member) => member.firebaseUid || member.firebase_uid || member.uid
      )
    ].filter((uid): uid is string => Boolean(uid))),
    [groupProject]
  );
  const groupProjectTasks = useMemo(
    () => accessibleTasks.filter((task) => {
      const taskProjectId = task.projectId || task.project_id;
      const taskProject = projects.find((project) => project.name === task.project);
      return taskProjectId
        ? taskProjectId === createProjectId
        : taskProject?.projectId === createProjectId;
    }),
    [accessibleTasks, projects, createProjectId]
  );

  const [forwardMsg, setForwardMsg] = useState<ChatMessage | null>(null);
  const [forwardSearch, setForwardSearch] = useState('');
  const [forwardSelectedConvIds, setForwardSelectedConvIds] = useState<string[]>([]);
  const [forwarding, setForwarding] = useState(false);

  const [clearOrDeleteModal, setClearOrDeleteModal] = useState<
    'clear' | 'delete' | 'delete-channel' | null
  >(null);
  const [isCatchingUp, setIsCatchingUp] = useState(false);
  const [sharingCatchUp, setSharingCatchUp] = useState(false);
  const [catchUpDraft, setCatchUpDraft] = useState<{
    conversationId: string;
    summaryId: string;
    title: string;
    summary: string;
    destination: 'channel';
  } | null>(null);
  const [viewerAttachment, setViewerAttachment] = useState<ChatAttachment | null>(null);

  // Refs
  const feedRef = useRef<HTMLDivElement | null>(null);
  const reactionDetailsPanelRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevThreadLenRef = useRef(0);
  const prevConvIdRef = useRef<string | null>(null);

  // Recording refs
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordedPeaksRef = useRef<number[]>([]);
  const recordingActionRef = useRef<'send' | 'cancel'>('cancel');
  const recordingTimerRef = useRef<number | null>(null);
  const recordingAnimRef = useRef<number | null>(null);
  const recordingAudioCtxRef = useRef<AudioContext | null>(null);
  const recordingAnalyserRef = useRef<AnalyserNode | null>(null);
  const recordingStartMsRef = useRef<number>(0);
  const recordingAccumMsRef = useRef<number>(0);
  const isPausedRecordingRef = useRef(false);
  useEffect(() => {
    isPausedRecordingRef.current = isPausedRecording;
  }, [isPausedRecording]);

  useLayoutEffect(() => {
    const panel = reactionDetailsPanelRef.current;
    const anchor = reactionDetailsAnchor;
    if (!reactionDetails || !anchor || !panel) return;

    const updatePosition = () => {
      const panelBounds = panel.getBoundingClientRect();
      const feedBounds = feedRef.current?.getBoundingClientRect();
      const viewportTop = Math.max(8, feedBounds?.top ?? 8);
      const viewportBottom = Math.min(window.innerHeight - 8, feedBounds?.bottom ?? window.innerHeight - 8);
      const gap = 8;
      const spaceAbove = anchor.top - viewportTop;
      const spaceBelow = viewportBottom - anchor.bottom;
      const opensUp = spaceBelow < panelBounds.height + gap && spaceAbove > spaceBelow;
      const preferredTop = opensUp
        ? anchor.top - panelBounds.height - gap
        : anchor.bottom + gap;
      const top = Math.max(
        viewportTop,
        Math.min(preferredTop, Math.max(viewportTop, viewportBottom - panelBounds.height))
      );
      const viewportLeft = Math.max(8, feedBounds?.left ?? 8);
      const viewportRight = Math.min(window.innerWidth - 8, feedBounds?.right ?? window.innerWidth - 8);
      const preferredLeft = anchor.left;
      const left = Math.max(
        viewportLeft,
        Math.min(preferredLeft, Math.max(viewportLeft, viewportRight - panelBounds.width))
      );

      setReactionDetailsPosition((current) =>
        current?.top === top && current.left === left ? current : { top, left }
      );
    };

    updatePosition();
    const resizeObserver = new ResizeObserver(updatePosition);
    resizeObserver.observe(panel);
    window.addEventListener('resize', updatePosition);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', updatePosition);
    };
  }, [reactionDetails, reactionDetailsAddOpen, reactionDetailsAnchor]);

  // Close menus on outside click
  useEffect(() => {
    const handleClickOutside = () => {
      setOpenMessageMenuId(null);
      setOpenMessageEmojiId(null);
      setOpenMessageEmojiRightId(null);
      setOpenMessageEmojiMaxWidth(null);
      setReactionDetails(null);
      setReactionDetailsAddOpen(false);
      setReactionDetailsPosition(null);
      setReactionDetailsAnchor(null);
      setThreadActionsOpen(false);
      setComposerEmojiOpen(false);
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  // Pending message context routing (e.g. jump to task chat message)
  useEffect(() => {
    if (!pendingMessageContext) return;
    const { conversationId, projectId, messageId } = pendingMessageContext;
    if (conversationId) {
      if (conversationId !== activeConversationId) {
        selectConversation(conversationId);
      }
    } else if (projectId) {
      const match = conversations.find((c) => c.projectId === projectId);
      if (match && match.id !== activeConversationId) {
        selectConversation(match.id);
      }
    }
    if (messageId) {
      window.setTimeout(() => {
        setHighlightedMessageId(messageId);
        const el = document.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 240);
      window.setTimeout(() => setHighlightedMessageId(null), 3200);
    }
    clearPendingMessageContext();
  }, [
    pendingMessageContext,
    conversations,
    activeConversationId,
    selectConversation,
    clearPendingMessageContext
  ]);

  // Auto-scroll to bottom when switching threads or receiving new messages
  useEffect(() => {
    const feed = feedRef.current;
    if (!feed) return;
    const convChanged = prevConvIdRef.current !== activeConversationId;
    const grew = messages.length > prevThreadLenRef.current;
    const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 180;

    if (convChanged || (grew && (nearBottom || prevThreadLenRef.current === 0))) {
      requestAnimationFrame(() => {
        if (feedRef.current) {
          feedRef.current.scrollTop = feedRef.current.scrollHeight;
        }
      });
    }
    prevConvIdRef.current = activeConversationId;
    prevThreadLenRef.current = messages.length;
  }, [activeConversationId, messages.length]);

  // Cleanup recorder on unmount
  const stopRecordingHardware = useCallback(() => {
    if (recordingTimerRef.current) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (recordingAnimRef.current) {
      cancelAnimationFrame(recordingAnimRef.current);
      recordingAnimRef.current = null;
    }
    if (recordingAudioCtxRef.current) {
      recordingAudioCtxRef.current.close().catch(() => {});
      recordingAudioCtxRef.current = null;
      recordingAnalyserRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      stopRecordingHardware();
    };
  }, [stopRecordingHardware]);

  // Derived conversation groupings
  const { channelConversations, directConversations, groupConversations } = useMemo(() => {
    const channels: Conversation[] = [];
    const directs: Conversation[] = [];
    const groups: Conversation[] = [];
    conversations.forEach((c) => {
      const t = (c.type || 'channel').toLowerCase();
      if (t === 'direct' || t === 'dm') directs.push(c);
      else if (t === 'group') groups.push(c);
      else channels.push(c);
    });
    return {
      channelConversations: channels,
      directConversations: directs,
      groupConversations: groups
    };
  }, [conversations]);

  // Map teammate UID -> direct conversation stats
  const dmByTeammateUid = useMemo(() => {
    const map = new Map<string, Conversation>();
    directConversations.forEach((c) => {
      const peer = (c.participants || []).find((p) => p.firebaseUid !== currentUid);
      if (peer?.firebaseUid) {
        map.set(peer.firebaseUid, c);
      }
    });
    return map;
  }, [directConversations, currentUid]);

  // Resolve display name and DM peer status for a conversation
  const getConversationDisplay = useCallback(
    (conv: Conversation) => {
      const t = (conv.type || 'channel').toLowerCase();
      if (t === 'direct' || t === 'dm') {
        const peer = (conv.participants || []).find((p) => p.firebaseUid !== currentUid);
        const peerUid = peer?.firebaseUid || '';
        const presence = peerUid ? presenceMap[peerUid] : undefined;
        const isOnline = Boolean(
          presence?.isOnline ?? peer?.isOnline
        );
        const lastSeenAt = presence?.lastSeenAt ?? peer?.lastSeenAt ?? null;
        return {
          displayName: peer?.name || conv.name || 'Direct Message',
          isDirect: true,
          peerUid,
          isOnline,
          lastSeenAt,
          subtitle: isOnline ? 'Online' : formatLastSeen(lastSeenAt)
        };
      }
      const count = conv.participants?.length || 0;
      return {
        displayName: conv.name || conv.title || (t === 'group' ? 'Group Chat' : 'Channel'),
        isDirect: false,
        peerUid: '',
        isOnline: false,
        lastSeenAt: null,
        subtitle:
          t === 'group'
            ? `${count} member${count === 1 ? '' : 's'} · Group conversation`
            : `${count} member${count === 1 ? '' : 's'} · Project channel`
      };
    },
    [currentUid, presenceMap]
  );

  // Merge chronological timeline of messages + call logs
  const timeline = useMemo<TimelineEntry[]>(() => {
    const seenIds = new Set<string>();
    const msgEntries: Extract<TimelineEntry, { kind: 'message' }>[] = [];
    messages.forEach((msg) => {
      const entryId = `msg_${msg.id}`;
      if (!msg.id || seenIds.has(entryId)) return;
      seenIds.add(entryId);
      msgEntries.push({
        kind: 'message',
        id: entryId,
        timestampMs: new Date(msg.createdAt || 0).getTime() || 0,
        message: msg
      });
    });

    const callEntries: Extract<TimelineEntry, { kind: 'call' }>[] = [];
    callHistory.forEach((call) => {
      const entryId = `call_${call.callId}`;
      if (!call.callId || seenIds.has(entryId)) return;
      seenIds.add(entryId);
      callEntries.push({
        kind: 'call',
        id: entryId,
        timestampMs: new Date(call.startedAt || 0).getTime() || 0,
        call
      });
    });

    const orderedEntries = [...msgEntries, ...callEntries].sort((a, b) => a.timestampMs - b.timestampMs);
    if (String(activeConversation?.type || '').toLowerCase() !== 'channel') return orderedEntries;

    const datedEntries: TimelineEntry[] = [];
    let previousDate = '';
    for (const entry of orderedEntries) {
      const date = new Date(entry.timestampMs);
      const dateKey = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
      if (dateKey !== previousDate) {
        datedEntries.push({
          kind: 'date',
          id: `date_${dateKey}`,
          label: date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
        });
        previousDate = dateKey;
      }
      datedEntries.push(entry);
    }
    return datedEntries;
  }, [messages, callHistory, activeConversation?.type]);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const hasRingingCallCard = useMemo(
    () => callHistory.some((c) => c.status === 'ringing' && !c.endedAt),
    [callHistory]
  );

  useEffect(() => {
    if (!hasRingingCallCard) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasRingingCallCard]);

  const activeConvDisplay = activeConversation ? getConversationDisplay(activeConversation) : null;

  // Restore a private Catch Me Up draft after refresh or channel switching.
  useEffect(() => {
    if (!activeConversationId || String(activeConversation?.type || '').toLowerCase() !== 'channel') {
      return;
    }

    let cancelled = false;
    const targetConversationId = activeConversationId;
    const channelTitle = activeConversation?.name || activeConvDisplay?.displayName || 'Channel';
    restorePendingCatchUpSummary(targetConversationId).then((draft) => {
      if (cancelled) return;
      setCatchUpDraft(
        draft
          ? {
              conversationId: targetConversationId,
              summaryId: draft.summaryId,
              title: channelTitle,
              summary: draft.summary,
              destination: 'channel'
            }
          : null
      );
    });

    return () => {
      cancelled = true;
    };
  }, [activeConversationId, activeConversation, activeConvDisplay?.displayName, restorePendingCatchUpSummary]);

  const visibleCatchUpDraft =
    isActiveChannel && catchUpDraft && catchUpDraft.conversationId === activeConversationId
      ? catchUpDraft
      : null;

  const activeLinkedTask = activeConversation?.linkedTaskId
    ? accessibleTasks.find(
        (task) => String(task.taskId || task.task_id || task.id) === activeConversation.linkedTaskId
      )
    : undefined;
  const activePeer = activeConversation?.participants?.find(
    (participant) => participant.firebaseUid !== currentUid
  );
  const activePeerAvatar = activePeer ? getAvatarSource(activePeer) : '';
  const activePeerInitials = activePeer?.initials || getUserInitials(activePeer?.name || activeConvDisplay?.displayName || 'Teammate');

  // Handle infinite scroll up for older messages
  const handleFeedScroll = () => {
    const feed = feedRef.current;
    if (!feed || loadingOlderMessages || !hasOlderMessages) return;
    if (feed.scrollTop < 80) {
      const prevHeight = feed.scrollHeight;
      loadOlderMessages().then(() => {
        requestAnimationFrame(() => {
          if (feedRef.current) {
            feedRef.current.scrollTop = feedRef.current.scrollHeight - prevHeight;
          }
        });
      });
    }
  };

  // Start or open a DM with a teammate
  const handleStartDirectMessage = async (mate: TeammateRecord) => {
    const existing = dmByTeammateUid.get(mate.firebaseUid);
    if (existing) {
      selectConversation(existing.id);
      return;
    }

    const sharedProject = projects.find((project) => {
      const memberUids = new Set([
        project.creatorFirebaseUid || '',
        ...project.acceptedMembers.map((member) =>
          String(member.firebaseUid || member.firebase_uid || member.uid || member.userId || '')
        )
      ]);
      return memberUids.has(currentUid) && memberUids.has(mate.firebaseUid);
    });

    if (!sharedProject) {
      showDashboardToast('You need a shared project to start a direct message.', 'info');
      return;
    }

    await createConversation({
      type: 'direct',
      projectId: sharedProject.projectId,
      memberFirebaseUids: [mate.firebaseUid]
    });
  };

  // Attachments handler
  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || !fileList.length) return;
    const files = Array.from(fileList);
    const currentTotal = pendingAttachments.reduce((sum, a) => sum + (Number(a.size) || 0), 0);
    const addedTotal = files.reduce((sum, f) => sum + f.size, 0);
    if (currentTotal + addedTotal > MAX_TOTAL_ATTACHMENT_BYTES) {
      showDashboardToast('Attachments exceed the 200 MB limit per message.', 'error');
      return;
    }
    try {
      const encoded = await Promise.all(
        files.map(async (file) => {
          const dataUrl = await readFileAsDataUrl(file);
          return {
            name: file.name,
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            mediaType: file.type || 'application/octet-stream',
            size: file.size,
            data: dataUrl,
            dataUrl
          } as ChatAttachment;
        })
      );
      setPendingAttachments((prev) => [...prev, ...encoded]);
    } catch (err: unknown) {
      showDashboardToast(getErrorMessage(err, 'Unable to attach file.'), 'error');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  // Composer submit (send new or save edit)
  const handleComposerSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeConversationId || isSending) return;
    const trimmed = composerText.trim();

    if (editingMsg) {
      if (!trimmed) return;
      setIsSending(true);
      try {
        await editMessage(editingMsg.id, trimmed);
        setEditingMsg(null);
        setComposerText('');
      } finally {
        setIsSending(false);
      }
      return;
    }

    if (!trimmed && !pendingAttachments.length) return;
    setIsSending(true);
    const attachmentsToSend = pendingAttachments.map((att) => ({
      ...att,
      fileName: att.fileName || att.name,
      mediaType: att.mimeType || 'application/octet-stream',
      data: att.dataUrl || (att.data as string)
    }));
    const replyId = replyingTo?.id || null;

    setComposerText('');
    setPendingAttachments([]);
    setReplyingTo(null);

    try {
      await sendMessage({
        body: trimmed,
        attachments: attachmentsToSend,
        replyToId: replyId
      });
    } finally {
      setIsSending(false);
      inputRef.current?.focus();
    }
  };

  // Voice recording pipeline
  const startVoiceRecording = async () => {
    if (!activeConversationId || isRecording) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showDashboardToast('Voice recording is not supported in this browser.', 'error');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const mimeCandidates = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus', 'audio/mp4', ''];
      const chosenMime = mimeCandidates.find((m) => !m || MediaRecorder.isTypeSupported(m)) || '';
      const recorder = chosenMime
        ? new MediaRecorder(stream, { mimeType: chosenMime })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;
      recordedChunksRef.current = [];
      recordedPeaksRef.current = [];
      recordingActionRef.current = 'cancel';
      recordingAccumMsRef.current = 0;
      recordingStartMsRef.current = Date.now();
      setRecordingSeconds(0);
      setIsPausedRecording(false);
      setIsRecording(true);

      // WebAudio analyser for waveform bars
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          recordingAudioCtxRef.current = ctx;
          recordingAnalyserRef.current = analyser;
          const bins = new Uint8Array(analyser.frequencyBinCount);

          const pump = () => {
            if (!recordingAnalyserRef.current) return;
            if (!isPausedRecordingRef.current) {
              recordingAnalyserRef.current.getByteFrequencyData(bins);
              const avg =
                bins.reduce((sum, v) => sum + v, 0) / Math.max(1, bins.length);
              const level = Math.max(12, Math.min(100, Math.round((avg / 140) * 100)));
              recordedPeaksRef.current.push(level);
              if (recordedPeaksRef.current.length > 2400) {
                recordedPeaksRef.current.shift();
              }
              setRecordingWaveBars((prev) => [...prev.slice(1), level]);
            }
            recordingAnimRef.current = requestAnimationFrame(pump);
          };
          recordingAnimRef.current = requestAnimationFrame(pump);
        }
      } catch {
        // Live visualizer is optional
      }

      recordingTimerRef.current = window.setInterval(() => {
        if (!isPausedRecordingRef.current) {
          const elapsed = recordingAccumMsRef.current + (Date.now() - recordingStartMsRef.current);
          setRecordingSeconds(Math.floor(elapsed / 1000));
        }
      }, 250);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const action = recordingActionRef.current;
        const mimeType = recorder.mimeType || chosenMime || 'audio/webm';
        const finalDuration = Math.max(
          1,
          Math.round(
            (recordingAccumMsRef.current +
              (isPausedRecordingRef.current ? 0 : Date.now() - recordingStartMsRef.current)) /
              1000
          )
        );
        const chunks = recordedChunksRef.current.slice();
        const rawPeaks = recordedPeaksRef.current.slice();

        stopRecordingHardware();
        setIsRecording(false);
        setIsPausedRecording(false);

        if (action !== 'send' || !chunks.length) return;
        try {
          const blob = new Blob(chunks, { type: mimeType });
          const dataUrl = await blobToDataUrl(blob);
          const ext = mimeType.includes('ogg') ? 'ogg' : mimeType.includes('mp4') ? 'm4a' : 'webm';
          const fileName = `voice-note-${Date.now()}.${ext}`;
          const peaks = normalizePeaks(rawPeaks).map((peak) => peak / 100);
          await sendMessage({
            body: '',
            attachments: [
              {
                name: fileName,
                fileName,
                mimeType,
                mediaType: mimeType,
                size: blob.size,
                data: dataUrl,
                dataUrl,
                isVoiceNote: true,
                is_voice_note: true,
                durationSeconds: finalDuration,
                duration_seconds: finalDuration,
                waveformPeaks: peaks,
                waveform_peaks: peaks
              } as ChatAttachment
            ],
            replyToId: replyingTo?.id || null
          });
          setReplyingTo(null);
        } catch (err: unknown) {
          showDashboardToast(getErrorMessage(err, 'Unable to send voice note.'), 'error');
        }
      };

      recorder.start(200);
    } catch (err: unknown) {
      stopRecordingHardware();
      setIsRecording(false);
      showDashboardToast(
        getErrorMessage(err, 'Microphone permission is required for voice notes.'),
        'error'
      );
    }
  };

  const togglePauseRecording = () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (!isPausedRecording && rec.state === 'recording') {
      rec.pause();
      recordingAccumMsRef.current += Date.now() - recordingStartMsRef.current;
      setIsPausedRecording(true);
    } else if (isPausedRecording && rec.state === 'paused') {
      rec.resume();
      recordingStartMsRef.current = Date.now();
      setIsPausedRecording(false);
    }
  };

  const finishVoiceRecording = (action: 'send' | 'cancel') => {
    recordingActionRef.current = action;
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    } else {
      stopRecordingHardware();
      setIsRecording(false);
      setIsPausedRecording(false);
    }
  };

  // Catch Me Up AI Briefing
  const handleCatchMeUp = async () => {
    if (!activeConversationId || isCatchingUp) return;
    const conversation = activeConversation;
    if (!conversation || String(conversation.type).toLowerCase() !== 'channel') return;
    setIsCatchingUp(true);
    try {
      const draft = await catchUpConversation(activeConversationId);
      if (draft) {
        setCatchUpDraft({
          conversationId: activeConversationId,
          summaryId: draft.summaryId,
          title: conversation.name || activeConvDisplay?.displayName || 'Conversation',
          summary: draft.summary,
          destination: 'channel'
        });
      }
    } finally {
      setIsCatchingUp(false);
    }
  };

  const handleShareCatchUp = async () => {
    if (!catchUpDraft || sharingCatchUp) return;
    setSharingCatchUp(true);
    const shared = await shareCatchUpSummary(catchUpDraft.conversationId, catchUpDraft.summaryId);
    setSharingCatchUp(false);
    if (shared) setCatchUpDraft(null);
  };

  // Convert message to task
  const handleConvertMessageToTask = (msg: ChatMessage) => {
    const projectId =
      activeConversation?.projectId || msg.linkedProjectId || projects[0]?.projectId || '';
    const cleanedBody = (msg.body || '').trim();
    const firstLine = cleanedBody.split('\n')[0]?.slice(0, 90) || 'Follow-up task from chat';
    setActiveModal({
      type: 'createTask',
      projectId,
      prefill: {
        title: firstLine,
        description: cleanedBody
      }
    });
  };

  // Create Channel / Group / Direct modal submit
  const handleCreateConversationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createModalType || creatingConv) return;
    if (createModalType === 'direct' && !createSelectedUids.length) {
      showDashboardToast('Select a teammate to message.', 'error');
      return;
    }
    if (createModalType === 'group' && createSelectedUids.length < 2) {
      showDashboardToast('Select at least two teammates for the group.', 'error');
      return;
    }
    if (createModalType === 'group' && !createProjectId) {
      showDashboardToast('Select a project for the group.', 'error');
      return;
    }
    if ((createModalType === 'channel' || createModalType === 'group') && !createName.trim()) {
      showDashboardToast('Please enter a name.', 'error');
      return;
    }

    setCreatingConv(true);
    try {
      const created = await createConversation({
        type: createModalType,
        name: createName.trim() || undefined,
        projectId:
          (createModalType === 'channel' || createModalType === 'group') && createProjectId
            ? createProjectId
            : undefined,
        linkedTaskId: createModalType === 'group' ? createLinkedTaskId || undefined : undefined,
        memberFirebaseUids: createSelectedUids
      });
      if (created) {
        setCreateModalType(null);
        setCreateName('');
        setCreateProjectId('');
        setCreateLinkedTaskId('');
        setCreateSelectedUids([]);
        setCreateMemberSearch('');
      }
    } finally {
      setCreatingConv(false);
    }
  };

  // Forward modal submit
  const handleForwardSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!forwardMsg || !forwardSelectedConvIds.length || forwarding) return;
    setForwarding(true);
    try {
      await Promise.all(
        forwardSelectedConvIds.map((targetId) => forwardMessage(forwardMsg, targetId))
      );
      setForwardMsg(null);
      setForwardSelectedConvIds([]);
      setForwardSearch('');
    } finally {
      setForwarding(false);
    }
  };

  // Refresh linked tasks when returning or opening task
  const handleOpenLinkedTask = async (msg: ChatMessage) => {
    if (!msg.linkedTaskId) return;
    await refreshAllDashboardData().catch(() => {});
    openTaskDetails(msg.linkedTaskId);
  };

  // Filtered teammates for Create modal
  const filteredCreateTeammates = useMemo(() => {
    const q = createMemberSearch.trim().toLowerCase();
    const candidates = createModalType === 'group'
      ? teammates.filter((teammate) =>
          teammate.firebaseUid !== currentUid && groupProjectMemberUids.has(teammate.firebaseUid)
        )
      : createModalType === 'direct'
        ? teammates.filter((teammate) =>
            teammate.firebaseUid !== currentUid && projects.some((project) => {
              const projectMemberUids = new Set([
                project.creatorFirebaseUid,
                ...(project.acceptedMembers || []).map(
                  (member) => member.firebaseUid || member.firebase_uid || member.uid
                )
              ].filter((uid): uid is string => Boolean(uid)));
              return projectMemberUids.has(currentUid) && projectMemberUids.has(teammate.firebaseUid);
            })
          )
        : createModalType === 'channel'
          ? teammates.filter((teammate) => teammate.firebaseUid !== currentUid)
      : teammates;
    return candidates.filter(
      (t) =>
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.email.toLowerCase().includes(q)
    );
  }, [teammates, projects, createMemberSearch, createModalType, currentUid, groupProjectMemberUids]);

  const channelProject = projects.find(
    (project) => project.projectId === activeConversation?.projectId
  );
  const channelProjectMemberUids = new Set([
    channelProject?.creatorFirebaseUid,
    ...(channelProject?.acceptedMembers || []).map(
      (member) => member.firebaseUid || member.firebase_uid || member.uid
    )
  ].filter((uid): uid is string => Boolean(uid)));
  const currentChannelMemberUids = new Set(
    (activeConversation?.participants || [])
      .map((participant) => participant.firebaseUid || participant.firebase_uid || participant.uid)
      .filter((uid): uid is string => Boolean(uid))
  );
  const filteredAddableChannelMembers = teammates.filter((teammate) => {
    const query = channelMemberSearch.trim().toLowerCase();
    return channelProjectMemberUids.has(teammate.firebaseUid) &&
      !currentChannelMemberUids.has(teammate.firebaseUid) &&
      (!query || teammate.name.toLowerCase().includes(query) || teammate.email.toLowerCase().includes(query));
  });

  const visibleCreateMemberUids = filteredCreateTeammates.map((teammate) => teammate.firebaseUid);
  const allVisibleCreateMembersSelected =
    visibleCreateMemberUids.length > 0 &&
    visibleCreateMemberUids.every((uid) => createSelectedUids.includes(uid));
  const toggleVisibleCreateMembers = () => {
    const visibleUids = new Set(visibleCreateMemberUids);
    if (allVisibleCreateMembersSelected) {
      setCreateSelectedUids((previous) => previous.filter((uid) => !visibleUids.has(uid)));
      return;
    }

    const newUids = visibleCreateMemberUids.filter((uid) => !createSelectedUids.includes(uid));
    const availableSlots = Math.max(0, MAX_CONVERSATION_MEMBERS - createSelectedUids.length);
    if (newUids.length > availableSlots) {
      showDashboardToast(`You can select up to ${MAX_CONVERSATION_MEMBERS} members.`, 'error');
    }
    setCreateSelectedUids((previous) => [
      ...new Set([...previous, ...newUids.slice(0, availableSlots)])
    ]);
  };

  // Filtered conversations for Forward modal
  const forwardCandidates = useMemo(() => {
    const q = forwardSearch.trim().toLowerCase();
    return conversations.filter((c) => {
      if (c.id === forwardMsg?.conversationId) return false;
      const disp = getConversationDisplay(c);
      return !q || disp.displayName.toLowerCase().includes(q);
    });
  }, [conversations, forwardMsg, forwardSearch, getConversationDisplay]);

  const avatarTones = ['purple', 'blue', 'orange', 'pink'] as const;

  const renderConversationButton = (conv: Conversation) => {
    const isActive = conv.id === activeConversationId;
    const unread = Number(conv.unreadCount) || 0;
    const unreadCalls = Number(conv.unreadCallCount) || 0;
    const hasUnreadActivity = unread > 0 || unreadCalls > 0;
    const { displayName, isDirect, isOnline } = getConversationDisplay(conv);
    const peer = isDirect
      ? conv.participants?.find((participant) => participant.firebaseUid !== currentUid)
      : undefined;
    const avatarSource = peer ? getAvatarSource(peer) : '';
    const avatarInitials = peer?.initials || getUserInitials(displayName);
    const conversationType = String(conv.type).toLowerCase();
    const groupAvatar = conversationType === 'group'
      ? { color: GROUP_AVATAR_COLOR }
      : null;
    const channelAvatar = conversationType === 'channel'
      ? { color: '#74C4E8' }
      : null;
    const category = isDirect
      ? peer?.role || peer?.industry || 'Member'
      : conversationType === 'group'
        ? 'Group chat'
        : 'Project channel';

    return (
      <button
        key={conv.id}
        type="button"
        className={cx('messages-conversation', isActive && 'active', isActive && 'messages-conversation-active', hasUnreadActivity && 'has-unread')}
        onClick={() => selectConversation(conv.id)}
      >
        <span
          className={cx(
            'messages-conversation-avatar',
            groupAvatar && 'messages-conversation-group-avatar',
            channelAvatar && 'messages-conversation-channel-avatar'
          )}
          style={groupAvatar || channelAvatar ? {
            backgroundColor: (groupAvatar || channelAvatar)?.color,
            borderColor: (groupAvatar || channelAvatar)?.color,
            color: '#FFFFFF'
          } : undefined}
        >
          {avatarSource ? (
            <img src={avatarSource} alt="" />
          ) : groupAvatar ? (
            <svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path
                fill="currentColor"
                d="M3 2h10v2H3zm12 0h6v2h-6zM3 10h10v2H3zm12 0h6v2h-6zm-4-6h2v6h-2zm8 0h2v6h-2zM3 4h2v6H3zM0 14h2v8H0zm14 0h2v8h-2zm8 0h2v8h-2zM2 14h12v2H2zm16 0h4v2h-4z"
              />
            </svg>
          ) : channelAvatar ? (
            <svg viewBox="0 0 36 36" aria-hidden="true" focusable="false">
              <path
                fill="currentColor"
                d="M31.87 10h-5.55l1-4.83A1 1 0 0 0 26.35 4h-2a1 1 0 0 0-1 .78L22.33 10h-5.4l1-4.83A1 1 0 0 0 17 4h-2a1 1 0 0 0-1 .78L13 10H7a1 1 0 0 0-1 .8l-.41 2a1 1 0 0 0 1 1.2h5.55l-1.64 8h-6a1 1 0 0 0-1 .8l-.41 2a1 1 0 0 0 1 1.2h5.59l-1 4.83a1 1 0 0 0 1 1.17h2a1 1 0 0 0 .95-.78L13.67 26h5.4l-1 4.83A1 1 0 0 0 19 32h2a1 1 0 0 0 1-.78L23.05 26h6a1 1 0 0 0 1-.8l.4-2a1 1 0 0 0-1-1.2h-5.58l1.63-8h6a1 1 0 0 0 1-.8l.41-2a1 1 0 0 0-1.04-1.2m-12 12h-5.4l1.64-8h5.4Z"
              />
            </svg>
          ) : (
            avatarInitials
          )}
          {isDirect && isOnline && <span className={cx('messages-conversation-online')} />}
        </span>

        <span className={cx('messages-conversation-details')}>
          <span className={cx('messages-conversation-title-row')}>
            <strong className={cx('messages-conversation-name')}>{displayName}</strong>
            <time className={cx('messages-conversation-date')} dateTime={conv.lastMessageAt || undefined}>
              {formatConversationDate(conv.lastMessageAt)}
            </time>
          </span>
          <span className={cx('messages-conversation-category')}>{category}</span>
          <span className={cx('messages-conversation-preview')}>
            {conv.lastMessageText || 'No messages yet'}
          </span>
        </span>

        {hasUnreadActivity && (
          <span className={cx('messages-conversation-badges')}>
            {unread > 0 && (
              <span className={cx('messages-unread-count')} aria-label={`${unread} unread messages`}>
                {unread}
              </span>
            )}
            {unreadCalls > 0 && (
              <span
                className={cx('messages-unread-count', 'messages-unread-calls')}
                aria-label={`${unreadCalls} unread ${conv.unreadCallType === 'video' ? 'missed video calls' : 'missed calls'}`}
                title={`${unreadCalls} unread ${conv.unreadCallType === 'video' ? 'missed video calls' : 'missed calls'}`}
              >
                {conv.unreadCallType === 'video' ? (
                  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                    <path
                      fill="currentColor"
                      d="M2 20V4h16v6.5l4-4v11l-4-4V20zm2-2h12V6H4zm6.7-2l4.5-4.55l-1.4-1.4l-3.1 3.1L8.5 11H10V9H5v5h2v-1.7z"
                    />
                  </svg>
                ) : (
                  <MissedCallIcon width={10} height={10} />
                )}
                {unreadCalls}
              </span>
            )}
          </span>
        )}
      </button>
    );
  };

  return (
    <section
      id="messages-container"
      className={`${cx('messages-page')} messages-page`}
      aria-label="Team Messages"
    >
      {/* Left Sidebar: Channels, DMs, Groups, Teammates */}
      <aside className={cx('messages-sidebar')}>
        <div className={cx('messages-sidebar-header')}>
          <div>
            <h2>Messages</h2>
            <p>Channels, groups &amp; direct chats</p>
          </div>
          <button
            id="messages-new-channel"
            type="button"
            className={cx('messages-new-button')}
            title="New channel"
            aria-label="New channel"
            onClick={() => {
              setCreateName('');
              setCreateProjectId(projects[0]?.projectId || '');
              setCreateLinkedTaskId('');
              setCreateSelectedUids([]);
              setCreateMemberSearch('');
              setCreateModalType('channel');
            }}
          >
            +
          </button>
        </div>

        <div className={cx('messages-sidebar-actions')}>
          <button
            id="messages-new-direct"
            type="button"
            className={cx('messages-direct-button')}
            onClick={() => {
              setCreateName('');
              setCreateLinkedTaskId('');
              setCreateSelectedUids([]);
              setCreateMemberSearch('');
              setCreateModalType('direct');
            }}
          >
            Direct Message
          </button>
          <button
            id="messages-new-group"
            type="button"
            className={cx('messages-direct-button')}
            onClick={() => {
              setCreateName('');
              setCreateProjectId(activeProject?.projectId || projects[0]?.projectId || '');
              setCreateLinkedTaskId('');
              setCreateSelectedUids([]);
              setCreateMemberSearch('');
              setCreateModalType('group');
            }}
          >
            New Group
          </button>
        </div>

        <div id="messages-conversation-list" className={cx('messages-conversation-list')}>
          {loadingConversations && !conversations.length ? (
            <p className={cx('messages-list-empty')}>Loading conversations...</p>
          ) : !conversations.length ? (
            <p className={cx('messages-list-empty')}>
              No conversations yet. Start a channel or direct message.
            </p>
          ) : (
            <>
              {channelConversations.length > 0 && (
                <>
                  <div className={cx('messages-list-heading')}>Channels</div>
                  {channelConversations.map(renderConversationButton)}
                </>
              )}
              {directConversations.length > 0 && (
                <>
                  <div className={cx('messages-list-heading')}>Direct Messages</div>
                  {directConversations.map(renderConversationButton)}
                </>
              )}
              {groupConversations.length > 0 && (
                <>
                  <div className={cx('messages-list-heading')}>Groups</div>
                  {groupConversations.map(renderConversationButton)}
                </>
              )}
            </>
          )}
        </div>

        <div className={cx('messages-people-section')}>
          <div className={cx('messages-list-heading')}>Teammates</div>
          <div id="messages-people-list" className={cx('messages-people-list')}>
            <button type="button" className={cx('messages-person', 'messages-person-self')} disabled>
              <span className={cx('messages-person-avatar')}>
                {getAvatarSource(currentUser) ? (
                  <img
                    src={getAvatarSource(currentUser)}
                    alt={currentUser.name}
                    style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover' }}
                  />
                ) : (
                  getUserInitials(currentUser.name)
                )}
              </span>
              <span className={cx('messages-person-details')}>
                <strong>{currentUser.name} (You)</strong>
                <small>{currentUid && firebaseUser ? 'Online' : 'Offline'}</small>
              </span>
            </button>

            {teammates.map((mate) => {
              const existingDm = dmByTeammateUid.get(mate.firebaseUid);
              const unread =
                (Number(existingDm?.unreadCount) || 0) +
                (Number(existingDm?.unreadCallCount) || 0);
              return (
                <button
                  key={mate.firebaseUid}
                  type="button"
                  className={cx('messages-person')}
                  onClick={() => handleStartDirectMessage(mate)}
                >
                  <span className={cx('messages-person-avatar')}>
                    {mate.profileImage ? (
                      <img
                        src={mate.profileImage}
                        alt={mate.name}
                        style={{
                          width: '100%',
                          height: '100%',
                          borderRadius: '50%',
                          objectFit: 'cover'
                        }}
                      />
                    ) : (
                      mate.initials
                    )}
                  </span>
                  <span className={cx('messages-person-details')}>
                    <strong>{mate.name}</strong>
                    <small>{mate.isOnline ? 'Online' : formatLastSeen(mate.lastSeenAt)}</small>
                  </span>
                  {unread > 0 && (
                    <span className={cx('messages-person-message-count')}>{unread}</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </aside>

      {/* Main Conversation Thread */}
      <div className={cx('messages-thread')}>
        <header id="messages-thread-header" className={cx('messages-thread-header')}>
          {activeConversation && activeConvDisplay ? (
            <>
              <div className={cx('messages-thread-person')}>
                {activeConvDisplay.isDirect && (
                  <span className={cx('messages-thread-avatar')}>
                    {activePeerAvatar ? (
                      <img src={activePeerAvatar} alt="" />
                    ) : (
                      activePeerInitials
                    )}
                  </span>
                )}
                <div className={cx('messages-thread-person-details')}>
                  <h2>{activeConvDisplay.displayName}</h2>
                  {activeConvDisplay.isDirect ? (
                    <p
                      className={cx(
                        'messages-presence',
                        activeConvDisplay.isOnline
                          ? 'messages-presence-online'
                          : 'messages-presence-offline'
                      )}
                    >
                      {activeConvDisplay.isOnline && <span className={cx('messages-presence-dot')} />}
                      <span>{activeConvDisplay.subtitle}</span>
                    </p>
                  ) : (
                    <p>{activeConvDisplay.subtitle}</p>
                  )}
                  {activeConversation.linkedTaskId && (
                    <button
                      type="button"
                      className={cx('messages-linked-task', isActiveGroup && 'messages-linked-task-group')}
                      disabled={!activeLinkedTask}
                      onClick={() => {
                        if (activeLinkedTask) openTaskDetails(activeLinkedTask.id);
                      }}
                    >
                      {activeLinkedTask ? `Task: ${activeLinkedTask.title}` : 'Linked task unavailable'}
                    </button>
                  )}
                </div>
              </div>

              <div className={cx('messages-thread-actions')}>
                {!isActiveChannel && (
                  <>
                    <button
                      type="button"
                      className={cx('messages-header-call-button')}
                      title="Start voice call"
                      aria-label="Start voice call"
                      onClick={() => startCall('audio', activeConversation)}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
                      </svg>
                    </button>

                    <button
                      type="button"
                      className={cx('messages-header-call-button')}
                      title="Start video call"
                      aria-label="Start video call"
                      onClick={() => startCall('video', activeConversation)}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <polygon points="23 7 16 12 23 17 23 7" />
                        <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
                      </svg>
                    </button>
                  </>
                )}

                {String(activeConversation?.type).toLowerCase() === 'channel' && (
                  <>
                    <span className={cx('catch-up-header-divider')} aria-hidden="true" />
                    <button
                      type="button"
                      className={cx('catch-up-ai-btn')}
                      disabled={isCatchingUp}
                      onClick={handleCatchMeUp}
                    >
                      {isCatchingUp ? 'Preparing...' : 'Catch Me Up'}
                    </button>
                  </>
                )}

                <div
                  className={cx('message-actions', threadActionsOpen && 'open')}
                  style={{ position: 'relative', right: 'auto', left: 'auto', visibility: 'visible', opacity: 1 }}
                  hidden={isActiveChannel && !canDeleteActiveChannel}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    className={cx('message-actions-trigger')}
                    aria-label="Conversation options"
                    aria-expanded={threadActionsOpen}
                    onClick={() => setThreadActionsOpen((prev) => !prev)}
                  >
                    ⋮
                  </button>
                  <div
                    className={cx(
                      'message-actions-menu',
                      'messages-thread-actions-menu',
                      isActiveChannel && 'channel-menu'
                    )}
                    hidden={!threadActionsOpen}
                  >
                    {!isActiveChannel && (
                      <button
                        type="button"
                        className={cx('message-action-option')}
                        onClick={() => {
                          setThreadActionsOpen(false);
                          setClearOrDeleteModal('clear');
                        }}
                      >
                        Clear messages and calls
                      </button>
                    )}
                    {isActiveChannel ? (
                      canDeleteActiveChannel && (
                        <>
                          <button
                            type="button"
                            className={cx('message-action-option')}
                            onClick={() => {
                              setThreadActionsOpen(false);
                              setChannelMemberSearch('');
                              setSelectedChannelMemberUids([]);
                              setAddChannelMembersOpen(true);
                            }}
                          >
                            Add members
                          </button>
                          <button
                            type="button"
                            className={cx('message-action-option', 'destructive')}
                            onClick={() => {
                              setThreadActionsOpen(false);
                              setClearOrDeleteModal('delete-channel');
                            }}
                          >
                            Delete channel
                          </button>
                        </>
                      )
                    ) : (
                      <button
                        type="button"
                        className={cx('message-action-option', 'destructive')}
                        onClick={() => {
                          setThreadActionsOpen(false);
                          setClearOrDeleteModal('delete');
                        }}
                      >
                        Delete chat
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div>
              <h2>Select a conversation</h2>
              <p>Choose a teammate or channel to begin messaging.</p>
            </div>
          )}
        </header>

        <div id="messages-error" className={cx('messages-error')} hidden={!messagesError}>
          {messagesError}
        </div>

        <div
          id="messages-feed"
          ref={feedRef}
          className={cx('messages-feed')}
          onScroll={handleFeedScroll}
        >
          {!activeConversation ? (
            <div className={cx('messages-placeholder')}>
              Select a channel, group, or direct conversation from the left panel.
            </div>
          ) : loadingMessages ? (
            <div className={cx('messages-placeholder')}>Loading conversation...</div>
          ) : !timeline.length ? (
            <div className={cx('messages-placeholder')}>
              No messages yet. Say hello to start the conversation.
            </div>
          ) : (
            <>
              {loadingOlderMessages && (
                <div className={cx('messages-placeholder')} style={{ margin: '4px auto' }}>
                  Loading earlier messages...
                </div>
              )}

              {timeline.map((entry) => {
                if (entry.kind === 'date') {
                  return (
                    <div key={entry.id} className={cx('message-date-divider')}>
                      <span>{entry.label}</span>
                    </div>
                  );
                }

                if (entry.kind === 'call') {
                  const call = entry.call;
                  const missed = Boolean(call.isMissed);
                  const convType = String(
                    call.conversationType || activeConversation?.type || ''
                  ).toLowerCase();
                  const isGroupCallCard = convType === 'group';
                  const isDirectCallCard = convType === 'direct' || convType === 'dm';
                  const isUnansweredRingExpired =
                    call.status === 'ringing' &&
                    (call.ringExpiresAt
                      ? new Date(call.ringExpiresAt).getTime() <= nowMs
                      : false);
                  const effectiveMissed = missed || isUnansweredRingExpired;
                  const ongoing =
                    ['active', 'ringing', 'accepted'].includes(call.status) &&
                    !call.endedAt &&
                    !isUnansweredRingExpired;
                  const typeLabel = call.callType === 'video' ? 'Video call' : 'Voice call';
                  const durationLabel =
                    !effectiveMissed && call.status === 'ended' && call.durationSeconds
                      ? ` · ${formatClockSeconds(call.durationSeconds)}`
                      : '';
                  const isOwnCall = Boolean(currentUid) && call.initiatorUid === currentUid;
                  const acceptedParticipants = (call.participants || []).filter(
                    (participant) =>
                      String(participant.status || '').toLowerCase() === 'accepted'
                  );
                  const selfParticipant = (call.participants || []).find(
                    (participant) => participant.firebaseUid === currentUid
                  );
                  const selfParticipantStatus = String(
                    selfParticipant?.status || call.participantStatus || ''
                  ).toLowerCase();
                  const isAlreadyInCall =
                    activeCall?.call.callId === call.callId ||
                    selfParticipantStatus === 'accepted' ||
                    (isOwnCall && call.status === 'ringing' && !selfParticipant);
                  const hasOtherAcceptedParticipants = acceptedParticipants.some(
                    (participant) => participant.firebaseUid !== currentUid
                  );
                  const canJoinGroupCall =
                    !isDirectCallCard &&
                    isGroupCallCard &&
                    ongoing &&
                    hasOtherAcceptedParticipants &&
                    !isAlreadyInCall &&
                    acceptedParticipants.length < 4 &&
                    !activeCall;
                  const initiatorParticipant = activeConversation?.participants?.find(
                    (participant) =>
                      (participant.firebaseUid || participant.firebase_uid || participant.uid) ===
                      call.initiatorUid
                  );
                  const callAvatar = isOwnCall
                    ? getAvatarSource(currentUser)
                    : getAvatarSource(initiatorParticipant) ||
                      getAvatarSource({ profileImage: call.initiatorAvatar }) ||
                      getAvatarSource(activePeer);
                  const callInitials = getUserInitials(
                    isOwnCall
                      ? currentUser.name || 'You'
                      : initiatorParticipant?.name || call.initiatorName || activePeer?.name || 'Teammate'
                  );
                  return (
                    <div
                      key={entry.id}
                      className={cx(
                        'call-log-row',
                        'is-direct-thread',
                        isOwnCall && 'own'
                      )}
                    >
                      {!isOwnCall && (
                        <span className={cx('message-row-avatar', 'received')}>
                          {callAvatar ? <img src={callAvatar} alt="" /> : callInitials}
                        </span>
                      )}
                      <div className={cx('call-log-card', effectiveMissed && 'is-missed')}>
                        <span className={cx('call-log-icon')} aria-hidden="true">
                          {effectiveMissed ? (
                            call.callType === 'video' ? (
                              <svg viewBox="0 0 24 24">
                                <path
                                  fill="currentColor"
                                  d="M2 20V4h16v6.5l4-4v11l-4-4V20zm2-2h12V6H4zm0 0V6zm6.7-2l4.5-4.55l-1.4-1.4l-3.1 3.1L8.5 11H10V9H5v5h2v-1.7z"
                                />
                              </svg>
                            ) : (
                              <MissedCallIcon />
                            )
                          ) : call.callType === 'video' && !isOwnCall ? (
                            <svg viewBox="0 0 24 24">
                              <path
                                fill="none"
                                stroke="currentColor"
                                strokeLinecap="square"
                                strokeMiterlimit="2"
                                strokeWidth="1.5"
                                d="M2.75 5.75h13v12.5h-13zm13.86 3.99l3.78-2.23l.86-.51v10l-.86-.51l-3.78-2.23l-.86-.51v-3.5z"
                              />
                              <path
                                fill="none"
                                stroke="currentColor"
                                strokeLinecap="square"
                                strokeLinejoin="miter"
                                strokeWidth="1.6"
                                d="m12.4 8.9l-6.2 6.2m0-2.8v2.8h2.8"
                              />
                            </svg>
                          ) : call.callType === 'video' ? (
                            <svg viewBox="0 0 24 24">
                              <path
                                fill="none"
                                stroke="currentColor"
                                strokeLinecap="square"
                                strokeMiterlimit="2"
                                strokeWidth="1.5"
                                d="M2.75 5.75h13v12.5h-13zm13.86 3.99l3.78-2.23l.86-.51v10l-.86-.51l-3.78-2.23l-.86-.51v-3.5z"
                              />
                              <path
                                fill="none"
                                stroke="currentColor"
                                strokeLinecap="square"
                                strokeLinejoin="miter"
                                strokeWidth="1.6"
                                d="M6.2 15.1l6.2-6.2m-2.8 0h2.8v2.8"
                              />
                            </svg>
                          ) : isOwnCall ? (
                            <svg viewBox="0 0 24 24">
                              <path
                                fill="currentColor"
                                d="M19.44 13c-.22 0-.45-.07-.67-.12a9.4 9.4 0 0 1-1.31-.39a2 2 0 0 0-2.48 1l-.22.45a12.2 12.2 0 0 1-2.66-2a12.2 12.2 0 0 1-2-2.66l.42-.28a2 2 0 0 0 1-2.48a10 10 0 0 1-.39-1.31c-.05-.22-.09-.45-.12-.68a3 3 0 0 0-3-2.49h-3a3 3 0 0 0-3 3.41a19 19 0 0 0 16.52 16.46h.38a3 3 0 0 0 2-.76a3 3 0 0 0 1-2.25v-3a3 3 0 0 0-2.47-2.9m.5 6a1 1 0 0 1-.34.75a1.06 1.06 0 0 1-.82.25A17 17 0 0 1 4.07 5.22a1.1 1.1 0 0 1 .25-.82a1 1 0 0 1 .75-.34h3a1 1 0 0 1 1 .79q.06.41.15.81a11 11 0 0 0 .46 1.55l-1.4.65a1 1 0 0 0-.49 1.33a14.5 14.5 0 0 0 7 7a1 1 0 0 0 .76 0a1 1 0 0 0 .57-.52l.62-1.4a14 14 0 0 0 1.58.46q.4.09.81.15a1 1 0 0 1 .79 1Zm1.92-16.32a1 1 0 0 0-.54-.54a1 1 0 0 0-.38-.08h-4a1 1 0 1 0 0 2h1.58l-3.29 3.3a1 1 0 0 0 0 1.41a1 1 0 0 0 1.41 0l3.3-3.29v1.58a1 1 0 0 0 2 0v-4a1 1 0 0 0-.08-.38"
                              />
                            </svg>
                          ) : (
                            <svg viewBox="0 0 24 24">
                              <g fill="none">
                                <path d="M21 22c-3.8 0-7.338-1.115-10.307-3.036a19.1 19.1 0 0 1-5.657-5.657A18.9 18.9 0 0 1 2 3h6.778L9.97 8.372l-2.024 2.024a15.07 15.07 0 0 0 5.657 5.657l2.024-2.025L21 15.223z" />
                                <path
                                  stroke="currentColor"
                                  strokeLinecap="square"
                                  strokeWidth="2"
                                  d="M21 22c-3.8 0-7.338-1.115-10.307-3.036a19.1 19.1 0 0 1-5.657-5.657A18.9 18.9 0 0 1 2 3h6.778L9.97 8.372l-2.024 2.024a15.07 15.07 0 0 0 5.657 5.657l2.024-2.025L21 15.223zM16.3 4.182l.074 3.46l3.461.075m-2.675-.86L20.616 3.4"
                                />
                              </g>
                            </svg>
                          )}
                        </span>
                        <div className={cx('call-log-copy')}>
                          <strong className={cx('call-log-label')}>
                            {effectiveMissed
                              ? isOwnCall
                                ? `No answer · ${typeLabel}`
                                : `Missed ${typeLabel.toLowerCase()}`
                              : call.status === 'declined'
                                ? `${typeLabel} declined`
                                : ongoing
                                  ? call.status === 'ringing'
                                    ? isOwnCall
                                      ? `Ringing · ${typeLabel}`
                                      : `Incoming ${typeLabel.toLowerCase()}`
                                    : `${typeLabel} in progress`
                                  : isOwnCall
                                    ? `Outgoing ${typeLabel.toLowerCase()}${durationLabel}`
                                    : `Incoming ${typeLabel.toLowerCase()}${durationLabel}`}
                          </strong>
                          <span className={cx('call-log-time')}>
                            {formatMessageTime(call.startedAt)}
                          </span>
                        </div>
                        {canJoinGroupCall && (
                          <button
                            type="button"
                            className="primary-button"
                            style={{ minHeight: '32px', padding: '6px 12px', fontSize: '11px' }}
                            onClick={() => joinOngoingCall(call)}
                          >
                            Join
                          </button>
                        )}
                      </div>
                      {isOwnCall && (
                        <span className={cx('message-row-avatar', 'sent')}>
                          {callAvatar ? <img src={callAvatar} alt="" /> : callInitials}
                        </span>
                      )}
                    </div>
                  );
                }

                const msg = entry.message;
                if (msg.deletedForEveryone) return null;

                const isCollabBot = msg.senderType === 'bot' || msg.senderFirebaseUid === 'collab-bot';

                const isOwn =
                  msg.senderType !== 'bot' &&
                  Boolean(currentUid) &&
                  (msg.senderFirebaseUid === currentUid || msg.senderId === currentUid);
                const isDirectThread = ['direct', 'dm'].includes(String(activeConversation?.type || '').toLowerCase());
                const isChannelThread = String(activeConversation?.type || '').toLowerCase() === 'channel';
                const isGroupThread = String(activeConversation?.type || '').toLowerCase() === 'group';
                const groupSender = isGroupThread
                  ? activeConversation?.participants?.find((participant) => {
                      const participantUids = [
                        participant.firebaseUid,
                        participant.firebase_uid,
                        participant.uid,
                        participant.id
                      ].filter(Boolean);
                      return participantUids.some(
                        (uid) => uid === msg.senderFirebaseUid || uid === msg.senderId
                      );
                    })
                  : undefined;
                const groupSenderName = isOwn
                  ? currentUser.name || groupSender?.name || msg.senderName || 'You'
                  : groupSender?.name || msg.senderName || 'Teammate';
                const groupSenderAvatar = isOwn
                  ? getAvatarSource(currentUser)
                  : getAvatarSource(groupSender) ||
                    String(msg.senderProfileImage || msg.senderAvatar || '');
                const groupSenderRole = String(
                  (isOwn ? currentUser.role : groupSender?.role || groupSender?.industry) || ''
                ).trim();
                const channelMember = isChannelThread
                  ? activeConversation?.participants?.find((participant) =>
                      (participant.firebaseUid || participant.firebase_uid || participant.uid) ===
                      msg.senderFirebaseUid
                    )
                  : undefined;
                const senderAvatar = isChannelThread
                  ? getAvatarSource(channelMember) ||
                    String(msg.senderProfileImage || msg.senderAvatar || '') ||
                    (isOwn ? getAvatarSource(currentUser) : '')
                  : isOwn
                    ? getAvatarSource(currentUser)
                    : getAvatarSource(activePeer) || String(msg.senderProfileImage || msg.senderAvatar || '');
                const channelSenderName =
                  channelMember?.name || (isOwn ? currentUser.name : msg.senderName) || 'Teammate';
                const channelSenderRole = String(
                  channelMember?.role || channelMember?.industry || (isOwn ? currentUser.role : '') || ''
                ).trim();
                const senderInitials = getUserInitials(
                  isGroupThread
                    ? groupSenderName
                    : isOwn
                      ? (currentUser.name || 'You')
                      : (isChannelThread ? channelSenderName : activePeer?.name || msg.senderName) || 'Teammate'
                );
                const isDeleted = Boolean(msg.deletedForEveryone);
                const reactionEntries = Object.entries(msg.reactions || {}).filter(
                  ([, uids]) => uids.length > 0
                );
                const reactionDetailsOpen = reactionDetails?.messageId === msg.id;
                const selectedReactionEmoji = reactionDetailsOpen ? reactionDetails.emoji : '';
                const selectedReactionUsers =
                  reactionEntries.find(([emoji]) => emoji === selectedReactionEmoji)?.[1] || [];
                const isReadByOther =
                  isOwn &&
                  (Boolean(msg.readAt) ||
                    (Array.isArray(msg.readBy) &&
                      msg.readBy.some((u) => u && u !== currentUid)));

                const messageContent = (
                  <>
                    {reactionEntries.length > 0 && (
                      <div
                        className={cx('message-reactions')}
                        onClick={(event) => event.stopPropagation()}
                      >
                        {reactionEntries.map(([emoji, uids]) => {
                          const reacted = Boolean(currentUid) && uids.includes(currentUid);
                          return (
                            <button
                              key={emoji}
                              type="button"
                              className={cx('message-reaction', reacted && 'active')}
                              aria-expanded={reactionDetailsOpen && selectedReactionEmoji === emoji}
                              onClick={(event) => {
                                const isAlreadyOpen =
                                  reactionDetails?.messageId === msg.id && reactionDetails.emoji === emoji;
                                if (isAlreadyOpen) {
                                  setReactionDetails(null);
                                  setReactionDetailsPosition(null);
                                  setReactionDetailsAnchor(null);
                                  return;
                                }

                                const triggerBounds = event.currentTarget.getBoundingClientRect();
                                setReactionDetailsPosition(null);
                                setReactionDetailsAnchor({
                                  top: triggerBounds.top,
                                  right: triggerBounds.right,
                                  bottom: triggerBounds.bottom,
                                  left: triggerBounds.left
                                });
                                setReactionDetails({ messageId: msg.id, emoji });
                                setReactionDetailsAddOpen(false);
                              }}
                            >
                              <span>{emoji}</span>
                              <span>{uids.length}</span>
                            </button>
                          );
                        })}
                        {reactionDetailsOpen && createPortal(
                          <section
                            className={cx('message-reaction-details')}
                            ref={reactionDetailsPanelRef}
                            style={{
                              top: `${reactionDetailsPosition?.top ?? 0}px`,
                              left: `${reactionDetailsPosition?.left ?? 0}px`,
                              visibility: reactionDetailsPosition ? 'visible' : 'hidden'
                            }}
                            role="dialog"
                            aria-label={`${selectedReactionUsers.length} ${selectedReactionUsers.length === 1 ? 'reaction' : 'reactions'}`}
                            onClick={(event) => event.stopPropagation()}
                          >
                            <header className={cx('message-reaction-details-header')}>
                              <strong>
                                {selectedReactionUsers.length} {selectedReactionUsers.length === 1 ? 'Reaction' : 'Reactions'}
                              </strong>
                              <button
                                type="button"
                                aria-label="Close reaction details"
                                onClick={() => setReactionDetails(null)}
                              >
                                <X size={15} aria-hidden="true" />
                              </button>
                            </header>
                            <div className={cx('message-reaction-tabs')} role="tablist" aria-label="Reactions">
                              {reactionEntries.map(([emoji, uids]) => (
                                <button
                                  key={emoji}
                                  type="button"
                                  role="tab"
                                  aria-selected={selectedReactionEmoji === emoji}
                                  className={cx(
                                    'message-reaction-tab',
                                    selectedReactionEmoji === emoji && 'active'
                                  )}
                                  onClick={() => setReactionDetails({ messageId: msg.id, emoji })}
                                >
                                  <span>{emoji}</span>
                                  <span>{uids.length}</span>
                                </button>
                              ))}
                              <button
                                type="button"
                                className={cx('message-reaction-add')}
                                aria-label="Add a reaction"
                                aria-expanded={reactionDetailsAddOpen}
                                onClick={() => setReactionDetailsAddOpen((open) => !open)}
                              >
                                <SmilePlus size={17} aria-hidden="true" />
                              </button>
                            </div>
                            {reactionDetailsAddOpen && (
                              <div className={cx('message-reaction-quick-list')}>
                                {QUICK_EMOJIS.map((emoji) => (
                                  <button
                                    key={emoji}
                                    type="button"
                                    aria-label={`React with ${emoji}`}
                                    onClick={() => {
                                      toggleReaction(msg.id, emoji);
                                      setReactionDetailsAddOpen(false);
                                    }}
                                  >
                                    {emoji}
                                  </button>
                                ))}
                              </div>
                            )}
                            <div className={cx('message-reaction-people')}>
                              {selectedReactionUsers.map((uid) => {
                                const isYou = uid === currentUid;
                                const participant = activeConversation?.participants?.find(
                                  (person) =>
                                    (person.firebaseUid || person.firebase_uid || person.uid) === uid
                                );
                                const teammate = teammates.find((person) => person.firebaseUid === uid);
                                const name = isYou
                                  ? 'You'
                                  : participant?.name || teammate?.name || msg.senderName || 'Teammate';
                                const avatar = isYou
                                  ? getAvatarSource(currentUser)
                                  : participant
                                    ? getAvatarSource(participant)
                                    : teammate
                                      ? getAvatarSource({ profileImage: teammate.profileImage })
                                      : '';
                                const personContent = (
                                  <>
                                    <span className={cx('message-reaction-person-avatar')}>
                                      {avatar ? <img src={avatar} alt="" /> : getUserInitials(name)}
                                    </span>
                                    <span className={cx('message-reaction-person-copy')}>
                                      <strong>{name}</strong>
                                    </span>
                                    <span className={cx('message-reaction-person-emoji')}>
                                      {selectedReactionEmoji}
                                    </span>
                                  </>
                                );
                                return (
                                  <div key={uid} className={cx('message-reaction-person')}>
                                    {personContent}
                                  </div>
                                );
                              })}
                              {!selectedReactionUsers.length && (
                                <p className={cx('message-reaction-empty')}>No reactions yet.</p>
                              )}
                            </div>
                          </section>,
                          document.body
                        )}
                      </div>
                    )}
                    <div
                      className={cx(
                        'message-bubble',
                        !isDeleted && 'has-message-toolbar',
                        isOwn && 'message-bubble-sent'
                      )}
                    >
                        {msg.isPinned && (
                          <div className={cx('message-pinned-label')}>📌 Pinned</div>
                        )}
                        {msg.forwardedFrom && (
                          <div className={cx('message-forwarded-label')}>
                            ↪ Forwarded from {msg.forwardedFrom.senderName || 'Teammate'}
                          </div>
                        )}
                        {msg.isDecision && (
                          <div className={cx('message-decision-label')}>✓ Decision</div>
                        )}
                        {msg.linkedTaskId && (
                          <button
                            type="button"
                            className={cx('message-linked-task-badge')}
                            onClick={() => handleOpenLinkedTask(msg)}
                          >
                            🗂 {msg.linkedTaskTitle || 'View Linked Task'}
                          </button>
                        )}

                        {msg.replyTo && !isDeleted && (
                          <div className={cx('message-reply-quote')}>
                            <strong>{msg.replyTo.senderName || 'Teammate'}</strong>
                            <span>{msg.replyTo.body || 'Attachment'}</span>
                          </div>
                        )}

                        {isDeleted ? (
                          <p className={cx('message-text', 'deleted')}>
                            This message was deleted.
                          </p>
                        ) : (
                          <>
                            {msg.body && (
                              <p
                                className={cx(
                                  'message-text',
                                  isOwn && 'message-text-sent'
                                )}
                              >
                                {msg.body}
                              </p>
                            )}

                            {(msg.attachments || []).map((att, idx) => {
                              const fileName = att.fileName || att.name || 'Attachment';
                              const mime = att.mimeType || att.type || '';
                              const src = att.dataUrl || att.data_url || att.url || '';
                              const isAudio =
                                Boolean(att.isVoiceNote) || mime.startsWith('audio/');
                              const isImage =
                                !isAudio &&
                                (mime.startsWith('image/') ||
                                  /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(fileName));

                              if (isAudio && src) {
                                return (
                                  <VoiceNotePlayer
                                    key={`${msg.id}_att_${idx}`}
                                    src={src}
                                    durationSeconds={att.durationSeconds}
                                    waveformPeaks={att.waveformPeaks}
                                  />
                                );
                              }

                              if (isImage && src) {
                                return (
                                  <button
                                    key={`${msg.id}_att_${idx}`}
                                    type="button"
                                    className={cx('message-attachment-preview', 'image')}
                                    onClick={() => setViewerAttachment(att)}
                                  >
                                    <img src={src} alt={fileName} />
                                  </button>
                                );
                              }

                              return (
                                <button
                                  key={`${msg.id}_att_${idx}`}
                                  type="button"
                                  className={cx(
                                    'message-attachment',
                                    'message-attachment-file'
                                  )}
                                  onClick={() => setViewerAttachment(att)}
                                >
                                  <span className={cx('message-file-icon')}>
                                    <FileTypeIcon fileName={fileName} mimeType={mime} size={28} />
                                  </span>
                                  <span className={cx('message-attachment-preview-details')}>
                                    <strong>{fileName}</strong>
                                    <small>{formatFileSize(att.size)}</small>
                                  </span>
                                </button>
                              );
                            })}
                          </>
                        )}

                        <div className={cx('message-time-row')}>
                          {msg.editedAt && !isDeleted && (
                            <span className={cx('message-edited-label')}>edited</span>
                          )}
                          <span className={cx('message-time')}>
                            {formatMessageTime(msg.createdAt)}
                          </span>
                          {isOwn && !isDeleted && (
                            <span
                              className={cx('message-status', isReadByOther && 'read')}
                              title={isReadByOther ? 'Read' : msg.optimistic ? 'Sending' : 'Sent'}
                            >
                              {msg.failed ? '!' : isReadByOther ? '✓✓' : '✓'}
                            </span>
                          )}
                        </div>

                        {/* Hover Actions Menu */}
                        {!isDeleted && (
                          <>
                            <div className={cx('message-action-toolbar')}>
                              <div
                                className={cx(
                                  'message-add-reaction-wrap',
                                  openMessageEmojiId === msg.id && 'open'
                                )}
                                onClick={(e) => e.stopPropagation()}
                              >
                              <button
                                type="button"
                                className={cx('message-add-reaction')}
                                aria-label="Add reaction"
                                onClick={(event) => {
                                  setOpenMessageMenuId(null);
                                  if (openMessageEmojiId === msg.id) {
                                    setOpenMessageEmojiId(null);
                                    setOpenMessageEmojiRightId(null);
                                    setOpenMessageEmojiMaxWidth(null);
                                    return;
                                  }

                                  const feedBounds = feedRef.current?.getBoundingClientRect();
                                  const triggerBounds = event.currentTarget.getBoundingClientRect();
                                  const feedLeft = feedBounds?.left ?? 0;
                                  const feedRight = feedBounds?.right ?? window.innerWidth;
                                  const gap = 5;
                                  const spaceLeft = Math.max(0, triggerBounds.left - feedLeft - gap);
                                  const spaceRight = Math.max(0, feedRight - triggerBounds.right - gap);
                                  const pickerWidth = Math.min(
                                    370,
                                    Math.max(0, (feedBounds?.width ?? window.innerWidth) - 24)
                                  );
                                  const defaultRight = isOwn;
                                  const defaultSpace = defaultRight ? spaceRight : spaceLeft;
                                  const alternateSpace = defaultRight ? spaceLeft : spaceRight;
                                  const opensRight = defaultSpace >= pickerWidth || defaultSpace >= alternateSpace
                                    ? defaultRight
                                    : !defaultRight;
                                  const availableSpace = opensRight ? spaceRight : spaceLeft;

                                  setOpenMessageEmojiRightId(opensRight ? msg.id : null);
                                  setOpenMessageEmojiMaxWidth(Math.min(pickerWidth, availableSpace));
                                  setOpenMessageEmojiId(msg.id);
                                }}
                              >
                                🤗
                              </button>
                              <div
                                className={cx('messages-emoji-menu')}
                                hidden={openMessageEmojiId !== msg.id}
                                style={openMessageEmojiId === msg.id ? {
                                  right: openMessageEmojiRightId === msg.id ? 'auto' : 'calc(100% + 5px)',
                                  left: openMessageEmojiRightId === msg.id ? 'calc(100% + 5px)' : 'auto',
                                  maxWidth: openMessageEmojiMaxWidth === null
                                    ? undefined
                                    : `${openMessageEmojiMaxWidth}px`
                                } : undefined}
                              >
                                {QUICK_EMOJIS.map((emoji) => (
                                  <button
                                    key={emoji}
                                    type="button"
                                    className={cx('messages-emoji-choice')}
                                    onClick={() => {
                                      toggleReaction(msg.id, emoji);
                                    }}
                                  >
                                    {emoji}
                                  </button>
                                ))}
                              </div>
                            </div>

                              <div
                                className={cx(
                                  'message-actions',
                                  openMessageMenuId === msg.id && 'open'
                                )}
                                onClick={(e) => e.stopPropagation()}
                              >
                              <button
                                type="button"
                                className={cx('message-actions-trigger')}
                                aria-label="Message options"
                                aria-expanded={openMessageMenuId === msg.id}
                                onClick={(event) => {
                                  setOpenMessageEmojiId(null);
                                  if (openMessageMenuId === msg.id) {
                                    setOpenMessageMenuId(null);
                                    setOpenMessageMenuUpId(null);
                                    return;
                                  }
                                  const feedBounds = feedRef.current?.getBoundingClientRect();
                                  const triggerBounds = event.currentTarget.getBoundingClientRect();
                                  const spaceBelow = feedBounds
                                    ? feedBounds.bottom - triggerBounds.top
                                    : window.innerHeight - triggerBounds.top;
                                  const spaceAbove = feedBounds
                                    ? triggerBounds.top - feedBounds.top
                                    : triggerBounds.top;
                                  const requiredSpace = Math.min(300, window.innerHeight * 0.6);
                                  const shouldOpenUp = isChannelThread || isDirectThread || isGroupThread;
                                  setOpenMessageMenuUpId(
                                    shouldOpenUp && spaceBelow < requiredSpace && spaceAbove > spaceBelow
                                      ? msg.id
                                      : null
                                  );
                                  setOpenMessageMenuId(msg.id);
                                }}
                              >
                                ⋮
                              </button>
                              <div
                                className={cx(
                                  'message-actions-menu',
                                  openMessageMenuUpId === msg.id && 'opens-up'
                                )}
                                hidden={openMessageMenuId !== msg.id}
                              >
                                <button
                                  type="button"
                                  className={cx('message-action-option', 'has-icon')}
                                  onClick={async () => {
                                    setOpenMessageMenuId(null);
                                    try {
                                      await navigator.clipboard.writeText(msg.body || '');
                                      showDashboardToast('Message copied.', 'success');
                                    } catch {
                                      showDashboardToast('Unable to copy message.', 'error');
                                    }
                                  }}
                                >
                                  <Copy size={16} aria-hidden="true" />
                                  <span>Copy</span>
                                </button>
                                <button
                                  type="button"
                                  className={cx('message-action-option', 'has-icon')}
                                  onClick={() => {
                                    setOpenMessageMenuId(null);
                                    setEditingMsg(null);
                                    setReplyingTo(msg);
                                    inputRef.current?.focus();
                                  }}
                                >
                                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                    <path fill="currentColor" d="M19 19v-4q0-1.25-.875-2.125T16 12H6.825l3.6 3.6L9 17l-6-6l6-6l1.425 1.4l-3.6 3.6H16q2.075 0 3.538 1.463T21 15v4z" />
                                  </svg>
                                  <span>Reply</span>
                                </button>
                                {isOwn && (
                                  <button
                                    type="button"
                                    className={cx('message-action-option', 'has-icon')}
                                    onClick={() => {
                                      setOpenMessageMenuId(null);
                                      setReplyingTo(null);
                                      setEditingMsg(msg);
                                      setComposerText(msg.body || '');
                                      inputRef.current?.focus();
                                    }}
                                  >
                                    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                      <path fill="currentColor" d="m9.896 20l1-1H21v1zM4 20v-2.52L17.18 4.288q.122-.121.324-.204t.41-.083q.188 0 .377.076q.19.076.355.216l1.068 1.073q.14.166.213.355q.073.19.073.372q0 .208-.08.407t-.207.326L6.52 20zM17.504 7.589L19 6.111L17.889 5l-1.477 1.496z" />
                                    </svg>
                                    <span>Edit message</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={cx('message-action-option', !msg.linkedTaskId && 'has-icon')}
                                  onClick={() => {
                                    setOpenMessageMenuId(null);
                                    if (msg.linkedTaskId) {
                                      handleOpenLinkedTask(msg);
                                    } else {
                                      handleConvertMessageToTask(msg);
                                    }
                                  }}
                                >
                                  {!msg.linkedTaskId && (
                                    <svg viewBox="0 0 48 48" width="16" height="16" aria-hidden="true">
                                      <path fill="currentColor" fillRule="evenodd" d="M38.83 2.905c-.103-.885-.615-1.692-1.45-2.116c-.821-.417-1.745-.36-2.498.023c-.663.338-1.643.88-2.985 1.727c-1.012.639-1.743 1.183-2.274 1.636c-.722.616-1.195 1.506-1.195 2.51c0 1.005.473 1.895 1.195 2.51c.53.454 1.262.998 2.274 1.637c1.342.847 2.322 1.39 2.985 1.727c.753.383 1.677.44 2.498.023c.835-.424 1.347-1.23 1.45-2.115c.06-.512.115-1.205.145-2.143q.795.07 1.445.145c1.168.135 2.025.98 2.175 2.172a66 66 0 0 1 .408 4.655a2 2 0 0 0 3.994-.22a70 70 0 0 0-.433-4.937c-.38-2.993-2.662-5.295-5.685-5.644a54 54 0 0 0-1.935-.187a22 22 0 0 0-.113-1.403M4.998 33.019a2 2 0 1 0-3.994.22c.111 2.016.27 3.651.432 4.933c.378 2.995 2.663 5.299 5.688 5.648a62 62 0 0 0 1.935.172q.045.555.11 1.103c.103.886.615 1.692 1.45 2.116c.821.417 1.746.36 2.498-.023c1.748-.89 3.631-1.973 5.26-3.363c.721-.616 1.194-1.506 1.194-2.51c0-1.005-.473-1.895-1.194-2.51c-1.629-1.39-3.512-2.473-5.26-3.364c-.753-.383-1.677-.44-2.498-.023c-.835.424-1.347 1.23-1.45 2.116a32 32 0 0 0-.19 2.44a48 48 0 0 1-1.396-.127c-1.17-.135-2.028-.983-2.178-2.176c-.15-1.185-.3-2.728-.407-4.652M15.57 1.009c-2.837-.037-5.696.014-8.555.217c-3.134.223-5.532 2.666-5.732 5.787a141 141 0 0 0 0 17.966c.2 3.12 2.598 5.564 5.732 5.786c3.607.256 7.223.287 10.81.165a2 2 0 1 0-.136-3.998c-3.475.119-6.948.088-10.391-.157c-1.12-.079-1.95-.91-2.023-2.052a137 137 0 0 1 0-17.454c.073-1.142.903-1.973 2.023-2.053a97 97 0 0 1 7.76-.212c.024.713.056 1.434.09 2.177a5.823 5.823 0 0 0 5.555 5.561c.626.03 1.5.059 2.263.082l.014 1.48a2 2 0 1 0 4-.037l-.018-1.934a2.3 2.3 0 0 0-.059-.49c-.593-2.547-2.084-4.97-3.979-6.864c-1.893-1.894-4.325-3.394-6.935-3.925a2.3 2.3 0 0 0-.419-.045M34 21c-2.846 0-5.09.1-6.73.217c-1.127.08-1.957.914-2.03 2.054C25.115 25.219 25 28.076 25 32s.115 6.78.24 8.73c.073 1.14.903 1.973 2.03 2.053c1.64.116 3.884.217 6.73.217s5.09-.1 6.73-.217c1.127-.08 1.957-.914 2.03-2.054c.125-1.948.24-4.805.24-8.729q0-1.717-.027-3.167a162 162 0 0 1-2.275-.09a5.827 5.827 0 0 1-5.563-5.562c-.032-.706-.062-1.447-.086-2.176Q34.54 21 34 21m-7.013-3.773A100 100 0 0 1 34 17q.822 0 1.58.01a2 2 0 0 1 .367.04c.657.131 3.834.903 6.967 4.036c2.917 2.917 3.787 5.872 4 6.792q.045.202.05.408q.035 1.678.036 3.714c0 4.001-.117 6.944-.248 8.985c-.2 3.124-2.603 5.566-5.738 5.788A100 100 0 0 1 34 47c-2.94 0-5.278-.104-7.013-.227c-3.136-.222-5.539-2.664-5.74-5.788C21.118 38.944 21 36.001 21 32s.117-6.944.248-8.985c.2-3.124 2.603-5.566 5.739-5.788" />
                                    </svg>
                                  )}
                                  <span>{msg.linkedTaskId ? 'Open linked task' : 'Convert to task'}</span>
                                </button>
                                <button
                                  type="button"
                                  className={cx('message-action-option', 'has-icon')}
                                  onClick={() => {
                                    setOpenMessageMenuId(null);
                                    toggleDecisionMessage(msg.id, !msg.isDecision);
                                  }}
                                >
                                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" aria-hidden="true">
                                    <path d="m12.57 3.32l2.61 2.61q.57.57 0 1.14l-2.61 2.61q-.57.57-1.14 0L8.82 7.07q-.57-.57 0-1.14l2.61-2.61q.57-.57 1.14 0M12 10.25v2.25m-6 2.75V12.5h12v2.75" />
                                    <rect width="6.5" height="6" x="2.75" y="15.25" rx="1.75" />
                                    <rect width="6.5" height="6" x="14.75" y="15.25" rx="1.75" />
                                  </svg>
                                  <span>{msg.isDecision ? 'Unmark decision' : 'Mark as decision'}</span>
                                </button>
                                <button
                                  type="button"
                                  className={cx('message-action-option', 'has-icon')}
                                  onClick={() => {
                                    setOpenMessageMenuId(null);
                                    togglePinMessage(msg.id, !msg.isPinned);
                                  }}
                                >
                                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                                    <path fill="currentColor" d="M14 12.41V5h1V4H8v1h1v7.41l-2 2V15h9v-.59zM17 14v2h-5v4.5l-.5 1.5l-.5-1.5V16H6v-2l2-2V6H7V3h9v3h-1v6z" />
                                  </svg>
                                  <span>{msg.isPinned ? 'Unpin message' : 'Pin message'}</span>
                                </button>
                                <button
                                  type="button"
                                  className={cx('message-action-option', 'has-icon')}
                                  onClick={() => {
                                    setOpenMessageMenuId(null);
                                    setForwardMsg(msg);
                                    setForwardSelectedConvIds([]);
                                    setForwardSearch('');
                                  }}
                                >
                                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" aria-hidden="true">
                                    <path d="M16 4L22 10L16 16M22 10L6 10C3.7909 10 2 11.7909 2 14L2 20" />
                                  </svg>
                                  <span>Forward</span>
                                </button>
                                <button
                                  type="button"
                                  className={cx('message-action-option', 'destructive', 'has-icon')}
                                  onClick={() => {
                                    setOpenMessageMenuId(null);
                                    deleteMessage(msg.id, 'me');
                                  }}
                                >
                                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeMiterlimit="10" aria-hidden="true">
                                    <path d="m19.75 12.25l.75-6.75h-1.75m-15.4 7.65l.775 6.975M8.5 23.5h10l1.25-11.25M11 5.5H2.5l.85 7.65M8.5 5.5h7.75M4.125 20.125L4.5 23.5h4m11.25-11.25L8.5 23.5m10.25-18L4.125 20.125M3.35 13.15L11 5.5m-7.75 6.75L14.5 23.5M4.25 5.5l14.625 14.625m.775-6.975L12 5.5M.5 5.5h22" />
                                  </svg>
                                  <span>Delete for me</span>
                                </button>
                              </div>
                              </div>
                            </div>
                          </>
                        )}
                      </div>

                  </>
                );
                const rowProps = {
                  id: msg.id,
                  isOwn,
                  isHighlighted: highlightedMessageId === msg.id,
                  hasReactions: reactionEntries.length > 0
                };

                if (isChannelThread) {
                  return (
                    <ChannelMessageRow
                      key={entry.id}
                      {...rowProps}
                      senderAvatar={senderAvatar}
                      senderInitials={senderInitials}
                      senderName={channelSenderName}
                      senderRole={channelSenderRole}
                      isBot={isCollabBot}
                      timestamp={formatMessageTime(msg.createdAt, { hour12: false })}
                    >
                      {messageContent}
                    </ChannelMessageRow>
                  );
                }

                if (isDirectThread) {
                  return (
                    <DirectMessageRow
                      key={entry.id}
                      {...rowProps}
                      senderAvatar={senderAvatar}
                      senderInitials={senderInitials}
                    >
                      {messageContent}
                    </DirectMessageRow>
                  );
                }

                return (
                  <GroupMessageRow
                    key={entry.id}
                    {...rowProps}
                    senderAvatar={groupSenderAvatar}
                    senderInitials={senderInitials}
                    senderName={groupSenderName}
                    senderRole={groupSenderRole}
                    timestamp={formatMessageTime(msg.createdAt, { hour12: false })}
                  >
                    {messageContent}
                  </GroupMessageRow>
                );
              })}

              {visibleCatchUpDraft && (
                <div className={cx('catch-up-private-row')}>
                  <div className={cx('catch-up-private-avatar')}>
                    <img src="/images/favicon.png" alt="Collab Bot" />
                  </div>
                  <div className={cx('catch-up-private-bubble')}>
                    <div className={cx('catch-up-private-meta')}>
                      <strong>Collab Bot</strong>
                      <span>Private to you</span>
                    </div>
                    <div className={cx('catch-up-preview-summary')}>{visibleCatchUpDraft.summary}</div>
                    <div className={cx('catch-up-private-actions')}>
                      <button
                        type="button"
                        className="outline-button"
                        disabled={sharingCatchUp}
                        onClick={() => setCatchUpDraft(null)}
                      >
                        Close
                      </button>
                      <button
                        type="button"
                        className={cx('catch-up-share-button')}
                        disabled={sharingCatchUp}
                        onClick={handleShareCatchUp}
                      >
                        <svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true">
                          <path fill="currentColor" d="M14 5v4C7 10 4 15 3 20c2.5-3.5 6-5.1 11-5.1V19l7-7zm2 4.83L18.17 12L16 14.17V12.9h-2c-2.07 0-3.93.38-5.66.95c1.4-1.39 3.2-2.48 5.94-2.85l1.72-.27z" />
                        </svg>
                        <span>{sharingCatchUp ? 'Sharing...' : 'Share to channel'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Composer */}
        <form
          id="messages-composer"
          className={cx('messages-composer', isRecording && 'is-recording')}
          onSubmit={handleComposerSubmit}
        >
          {/* Voice Recording Active Panel */}
          <div
            id="messages-recording-panel"
            className={cx('messages-recording-panel', isPausedRecording && 'is-paused')}
            hidden={!isRecording}
          >
            <div className={cx('messages-recording-heading')}>
              <span className={cx('messages-recording-indicator')} />
              <span>{isPausedRecording ? 'Recording paused' : 'Recording voice note'}</span>
              <span
                id="messages-voice-recording-status"
                className={cx('messages-voice-recording-status')}
              >
                {formatClockSeconds(recordingSeconds)}
              </span>
            </div>

            <div id="messages-recording-waveform" className={cx('messages-recording-waveform')}>
              {recordingWaveBars.map((barPct, idx) => (
                <span
                  key={idx}
                  className={cx('messages-waveform-bar')}
                  style={{ '--bar-height': `${barPct}%` } as React.CSSProperties}
                />
              ))}
            </div>

            <div className={cx('messages-recording-actions')}>
              <button
                id="messages-voice-cancel"
                type="button"
                className={cx('messages-recording-discard')}
                aria-label="Discard voice note"
                title="Discard voice note"
                onClick={() => finishVoiceRecording('cancel')}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <polyline points="3 6 5 6 21 6" />
                  <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                  <path d="M10 11v6" />
                  <path d="M14 11v6" />
                </svg>
              </button>

              <button
                id="messages-voice-pause"
                type="button"
                className={cx('messages-recording-pause')}
                onClick={togglePauseRecording}
              >
                {isPausedRecording ? (
                  <>
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <polygon points="7 5 19 12 7 19 7 5" />
                    </svg>
                    <span>Resume</span>
                  </>
                ) : (
                  <>
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="6" y="5" width="4" height="14" rx="1" />
                      <rect x="14" y="5" width="4" height="14" rx="1" />
                    </svg>
                    <span>Pause</span>
                  </>
                )}
              </button>

              <button
                id="messages-voice-send"
                type="button"
                className={cx('messages-recording-send')}
                aria-label="Send voice note"
                title="Send voice note"
                onClick={() => finishVoiceRecording('send')}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M22 2L11 13" />
                  <polygon points="22 2 15 22 11 13 2 9 22 2" />
                </svg>
              </button>
            </div>
          </div>

          <input
            ref={fileInputRef}
            id="messages-file-input"
            type="file"
            multiple
            hidden
            onChange={(e) => handleFilesSelected(e.target.files)}
          />

          <button
            type="button"
            className={cx('messages-attachment-button')}
            title="Attach file"
            aria-label="Attach file"
            disabled={!activeConversationId}
            onClick={() => fileInputRef.current?.click()}
          >
            +
          </button>

          <button
            id="messages-voice-record"
            type="button"
            className={cx('messages-voice-record', isRecording && 'is-recording')}
            title="Record voice note"
            aria-label="Record voice note"
            disabled={!activeConversationId}
            onClick={startVoiceRecording}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" y1="19" x2="12" y2="23" />
            </svg>
          </button>

          <div className={cx('messages-compose-field')}>
            {(replyingTo || editingMsg) && (
              <div className={cx('messages-composer-context')}>
                <div className={cx('messages-composer-context-details')}>
                  <strong>
                    {editingMsg
                      ? 'Editing message'
                      : `Replying to ${replyingTo?.senderName || 'Teammate'}`}
                  </strong>
                  <span>
                    {(editingMsg?.body || replyingTo?.body || 'Attachment').slice(0, 110)}
                  </span>
                </div>
                <button
                  type="button"
                  className={cx('messages-composer-context-close')}
                  aria-label="Cancel context"
                  onClick={() => {
                    setReplyingTo(null);
                    setEditingMsg(null);
                    if (editingMsg) setComposerText('');
                  }}
                >
                  ×
                </button>
              </div>
            )}

            <div id="messages-attachment-list" className={cx('messages-attachment-list')}>
              {pendingAttachments.map((att, idx) => (
                <span key={`${att.name}_${idx}`} className={cx('messages-attachment-tag')}>
                  <span>{att.fileName || att.name}</span>
                  <button
                    type="button"
                    aria-label="Remove attachment"
                    onClick={() =>
                      setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>

            <div className={cx('messages-input-row')}>
              <textarea
                ref={inputRef}
                id="messages-input"
                rows={1}
                placeholder={
                  activeConversationId
                    ? 'Write a message...'
                    : 'Select a conversation to start chatting'
                }
                disabled={!activeConversationId}
                value={composerText}
                onChange={(e) => setComposerText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleComposerSubmit();
                  }
                }}
              />
            </div>
          </div>

          <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
            <button
              id="messages-emoji-toggle"
              type="button"
              className={cx('messages-emoji-toggle')}
              title="Insert emoji"
              aria-label="Insert emoji"
              disabled={!activeConversationId}
              onClick={() => setComposerEmojiOpen((prev) => !prev)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <g fill="none">
                  <path fill="#ffef5e" d="M12 23c6.075 0 11-4.925 11-11S18.075 1 12 1S1 5.925 1 12s4.925 11 11 11" />
                  <path fill="#fff9bf" d="M12 4.826a11.8 11.8 0 0 1 10.994 7.517c0-.114.006-.228.006-.343a11 11 0 1 0-21.994.343A11.8 11.8 0 0 1 12 4.826" />
                  <path stroke="#191919" strokeLinecap="round" strokeLinejoin="round" d="M14.39 9.505a2.256 2.256 0 0 0 3.827 0m-8.609 0a2.256 2.256 0 0 1-3.826 0m.478 5.843a6.218 6.218 0 0 0 11.479 0" />
                  <path stroke="#191919" strokeLinecap="round" strokeLinejoin="round" d="M12 23c6.075 0 11-4.925 11-11S18.075 1 12 1S1 5.925 1 12s4.925 11 11 11" />
                </g>
              </svg>
            </button>
            <div
              id="messages-emoji-picker"
              className={cx('messages-emoji-picker')}
              hidden={!composerEmojiOpen}
            >
              {QUICK_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className={cx('messages-emoji-choice')}
                  onClick={() => {
                    setComposerText((prev) => `${prev}${emoji}`);
                    setComposerEmojiOpen(false);
                    inputRef.current?.focus();
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>

          <button
            type="submit"
            className={cx('messages-send-button', isSending && 'is-saving')}
            disabled={
              !activeConversationId ||
              isSending ||
              (!composerText.trim() && !pendingAttachments.length && !editingMsg)
            }
            aria-label={editingMsg ? 'Save message edit' : 'Send message'}
            title={editingMsg ? 'Save message' : 'Send message'}
          >
            {isSending ? (
              'Sending...'
            ) : (
              <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M22.617 13q-.165.186-.38.31l-.095.048l-17.993 8.496h.001A1.498 1.498 0 0 1 2.1 19.97L4.696 13zM3.28 2.016a1.5 1.5 0 0 1 .873.135v.001l17.989 8.494l.094.05q.216.121.38.304H4.694L2.1 4.038l-.037-.106a1.5 1.5 0 0 1-.025-.775l.03-.11a1.5 1.5 0 0 1 1.212-1.03" />
              </svg>
            )}
          </button>
        </form>
      </div>

      {/* Create Channel / Group / DM Modal */}
      {createModalType && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!creatingConv) setCreateModalType(null);
          }}
        >
          <form
            className={`modal messages-create-modal ${createModalType === 'group' ? 'messages-group-create-modal' : ''} ${createModalType === 'direct' ? 'messages-direct-create-modal' : ''} ${createModalType === 'channel' ? 'messages-channel-create-modal' : ''} ${createModalType === 'group' || createModalType === 'direct' || createModalType === 'channel' ? 'messages-chat-create-modal' : ''}`}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleCreateConversationSubmit}
          >
            <div className="messages-create-header">
              <div>
                <span className="messages-create-eyebrow">Team Messaging</span>
                <h2>
                  {createModalType === 'channel'
                    ? 'New Project Channel'
                    : createModalType === 'group'
                      ? 'New Group Chat'
                      : 'New Direct Message'}
                </h2>
                <p className="modal-copy">
                  {createModalType === 'channel'
                    ? 'Create a shared channel tied to a project or topic.'
                    : createModalType === 'group'
                      ? 'Start a general group or link the chat to a task.'
                      : 'Start a private 1-on-1 conversation with a teammate.'}
                </p>
              </div>
              <button
                type="button"
                className="close-modal"
                aria-label="Close modal"
                onClick={() => setCreateModalType(null)}
              >
                ×
              </button>
            </div>

            {createModalType !== 'direct' && (
              <label className="messages-create-label">
                <span>{createModalType === 'channel' ? 'Channel name' : 'Group name'}</span>
                <input
                  type="text"
                  required
                  placeholder={
                    createModalType === 'channel' ? 'e.g. design-reviews' : 'e.g. Sprint 4 Leads'
                  }
                  value={createName}
                  onChange={(e) => setCreateName(e.target.value)}
                />
              </label>
            )}

            {createModalType === 'group' && (
              <>
                <label className="messages-create-label">
                  <span>Project</span>
                  <select
                    required
                    value={createProjectId}
                    onChange={(e) => {
                      setCreateProjectId(e.target.value);
                      setCreateLinkedTaskId('');
                      setCreateSelectedUids([]);
                    }}
                  >
                    <option value="" disabled>Select a project</option>
                    {projects.map((project) => (
                      <option key={project.projectId} value={project.projectId}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="messages-create-label">
                  <span>Link to task (optional)</span>
                  <select
                    value={createLinkedTaskId}
                    disabled={!createProjectId}
                    onChange={(e) => {
                      const linkedTaskId = e.target.value;
                      setCreateLinkedTaskId(linkedTaskId);
                      const task = groupProjectTasks.find(
                        (candidate) => String(candidate.taskId || candidate.task_id || candidate.id) === linkedTaskId
                      );
                      if (!task) return;
                      const assignedUids = [
                        task.assigneeFirebaseUid,
                        task.assignee_firebase_uid,
                        ...(task.assigneeFirebaseUids || []),
                        ...(task.assignee_firebase_uids || []),
                        ...(task.assignees || []).map(
                          (assignee) => assignee.firebaseUid || assignee.firebase_uid || assignee.uid
                        )
                      ].filter(
                        (uid): uid is string =>
                          typeof uid === 'string' &&
                          uid !== currentUid &&
                          groupProjectMemberUids.has(uid)
                      );
                      setCreateSelectedUids((previous) =>
                        [...new Set([...previous, ...assignedUids])]
                      );
                    }}
                  >
                    <option value="">General group (no task)</option>
                    {groupProjectTasks.map((task) => (
                      <option
                        key={String(task.taskId || task.task_id || task.id)}
                        value={String(task.taskId || task.task_id || task.id)}
                      >
                        {task.title}
                      </option>
                    ))}
                  </select>
                  <small>Leave this blank to create a general group.</small>
                </label>
              </>
            )}

            {createModalType === 'channel' && projects.length > 0 && (
              <label className="messages-create-label">
                <span>Linked project (optional)</span>
                <select
                  value={createProjectId}
                  onChange={(e) => setCreateProjectId(e.target.value)}
                >
                  <option value="">Workspace-wide channel</option>
                  {projects.map((p) => (
                    <option key={p.projectId} value={p.projectId}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <section className={cx('messages-create-member-picker')} aria-label="Choose members">
              <div className={cx('messages-create-member-heading')}>
                <div className={cx('messages-create-member-heading-copy')}>
                  <strong>{createModalType === 'direct' ? 'Teammate' : 'Members'}</strong>
                  <span>
                    {createModalType === 'group'
                      ? 'Choose at least 2 teammates'
                      : createModalType === 'direct'
                        ? 'Choose one person to message'
                        : 'Add people to this channel'}
                  </span>
                </div>
                <div className={cx('messages-create-member-actions')}>
                  {createModalType !== 'direct' && filteredCreateTeammates.length > 0 && (
                    <button
                      type="button"
                      className={cx('messages-create-member-select-all')}
                      onClick={toggleVisibleCreateMembers}
                    >
                      {allVisibleCreateMembersSelected
                        ? 'Clear visible'
                        : createModalType === 'group'
                          ? 'Select all users'
                          : 'Select all'}
                    </button>
                  )}
                  <span className={cx('messages-create-member-count')}>
                    {createSelectedUids.length} selected
                  </span>
                </div>
              </div>

              <label className={cx('messages-create-member-search')}>
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search teammates"
                  placeholder="Search teammates"
                  value={createMemberSearch}
                  onChange={(e) => setCreateMemberSearch(e.target.value)}
                />
              </label>

              <div className={cx('messages-member-list')}>
                {createModalType === 'group' && !createProjectId ? (
                  <p className={cx('messages-list-empty')}>Choose a project to see its members.</p>
                ) : !filteredCreateTeammates.length ? (
                  <p className={cx('messages-list-empty')}>No matching teammates found.</p>
                ) : (
                  filteredCreateTeammates.map((mate) => {
                    const checked = createSelectedUids.includes(mate.firebaseUid);
                    return (
                      <label
                        key={mate.firebaseUid}
                        className={`messages-member-option ${checked ? 'selected' : ''}`}
                      >
                        <PersonAvatar
                          person={{
                            name: mate.name,
                            initials: mate.initials,
                            tone: mate.tone,
                            firebaseUid: mate.firebaseUid,
                            email: mate.email,
                            profileImage: mate.profileImage
                          } as Partial<import('../../types/dashboard').ProjectMember>}
                          className="messages-create-avatar"
                          size={30}
                        />
                        <span className={cx('messages-member-name')}>{mate.name}</span>
                        <input
                          type={createModalType === 'direct' ? 'radio' : 'checkbox'}
                          name="createConvMember"
                          checked={checked}
                          onChange={() => {
                            if (createModalType === 'direct') {
                              setCreateSelectedUids([mate.firebaseUid]);
                            } else {
                              setCreateSelectedUids((prev) =>
                                prev.includes(mate.firebaseUid)
                                  ? prev.filter((id) => id !== mate.firebaseUid)
                                  : [...prev, mate.firebaseUid]
                              );
                            }
                          }}
                        />
                      </label>
                    );
                  })
                )}
              </div>
            </section>

            <button
              type="submit"
              className={`primary-button full messages-create-submit ${createModalType === 'group' ? 'messages-group-create-submit' : ''} ${createModalType === 'group' || createModalType === 'direct' || createModalType === 'channel' ? 'messages-chat-create-submit' : ''}`}
              disabled={creatingConv}
            >
              {creatingConv
                ? 'Creating...'
                : createModalType === 'direct'
                  ? 'Open Direct Message'
                  : createModalType === 'group'
                    ? 'Create Group'
                    : 'Create Channel'}
                {(createModalType === 'group' || createModalType === 'direct' || createModalType === 'channel') && !creatingConv && (
                  <ArrowRight size={18} aria-hidden="true" />
                )}
            </button>
          </form>
        </div>
      )}

      {/* Forward Message Modal */}
      {forwardMsg && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!forwarding) setForwardMsg(null);
          }}
        >
          <form
            className={`modal ${cx('messages-forward-modal')}`}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleForwardSubmit}
          >
            <div className="messages-create-header">
              <div>
                <span className="messages-create-eyebrow">Team Messaging</span>
                <div className={cx('messages-forward-title-row')}>
                  <h2>Forward Message</h2>
                  <p className="modal-copy">
                    {forwardSelectedConvIds.length} selected
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="close-modal"
                aria-label="Close forward message modal"
                onClick={() => {
                  if (!forwarding) setForwardMsg(null);
                }}
              >
                ×
              </button>
            </div>

            <label className={cx('messages-forward-search')}>
              <Search size={18} aria-hidden="true" />
              <input
                type="search"
                placeholder="Search chats..."
                value={forwardSearch}
                onChange={(e) => setForwardSearch(e.target.value)}
              />
            </label>

            <div className={cx('messages-forward-preview')}>
              <div className={cx('messages-forward-sender')}>
                <span
                  className={cx(
                    'messages-forward-avatar',
                    forwardMsg.senderType === 'bot' && 'messages-forward-bot-avatar'
                  )}
                >
                  {getAvatarSource({
                    profileImage: forwardMsg.senderProfileImage || forwardMsg.senderAvatar
                  }) ? (
                    <img
                      src={getAvatarSource({
                        profileImage: forwardMsg.senderProfileImage || forwardMsg.senderAvatar
                      })}
                      alt=""
                    />
                  ) : (
                    getUserInitials(forwardMsg.senderName || 'T')
                  )}
                </span>
                <div className={cx('messages-forward-sender-details')}>
                  <strong>{forwardMsg.senderName || 'Teammate'}</strong>
                  <small>{formatMessageTime(forwardMsg.createdAt)}</small>
                </div>
              </div>
              <div className={cx('messages-forward-preview-content')}>
                <strong>Message</strong>
                <span>{forwardMsg.body || 'Attachment'}</span>
              </div>
            </div>

            <div className={cx('messages-forward-list')}>
              <div className={cx('messages-forward-section-title')}>Recent chats</div>
              {!forwardCandidates.length ? (
                <p className={cx('messages-forward-empty')}>No matching chats available.</p>
              ) : (
                forwardCandidates.map((conv, idx) => {
                  const selected = forwardSelectedConvIds.includes(conv.id);
                  const { displayName, subtitle } = getConversationDisplay(conv);
                  const toneClass = avatarTones[idx % avatarTones.length];
                  const isDirect = ['direct', 'dm'].includes(String(conv.type).toLowerCase());
                  const peer = (conv.participants || []).find((participant) =>
                    participant.firebaseUid !== currentUid
                  );
                  const avatarSource = isDirect ? getAvatarSource(peer) : '';
                  return (
                    <label
                      key={conv.id}
                      className={cx(
                        'messages-forward-recipient',
                        selected && 'selected'
                      )}
                    >
                      <span
                        className={cx(
                          'messages-forward-avatar',
                          toneClass === 'pink' ? 'pink' : toneClass
                        )}
                      >
                        {avatarSource ? (
                          <img src={avatarSource} alt="" />
                        ) : (
                          getUserInitials(displayName)
                        )}
                      </span>
                      <div className={cx('messages-forward-recipient-details')}>
                        <strong>{displayName}</strong>
                        <small>{subtitle}</small>
                      </div>
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() =>
                          setForwardSelectedConvIds((prev) =>
                            prev.includes(conv.id)
                              ? prev.filter((id) => id !== conv.id)
                              : [...prev, conv.id]
                          )
                        }
                      />
                    </label>
                  );
                })
              )}
            </div>

            <div className={cx('messages-forward-footer')}>
              <span className={cx('messages-forward-selected')}>
                {forwardSelectedConvIds.length
                  ? `${forwardSelectedConvIds.length} conversation${forwardSelectedConvIds.length > 1 ? 's' : ''} selected`
                  : 'Select at least one chat'}
              </span>
              <button
                type="submit"
                className={`primary-button ${cx('messages-forward-submit')}`}
                disabled={!forwardSelectedConvIds.length || forwarding}
              >
                {forwarding ? (
                  'Sending...'
                ) : (
                  <>
                    Forward
                    <ArrowRight size={16} aria-hidden="true" />
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Clear / Delete Conversation Confirmation Modal */}
      {clearOrDeleteModal && activeConversation && (
        <div className="modal-backdrop" onClick={() => setClearOrDeleteModal(null)}>
          <div
            className={`modal messages-create-modal messages-clear-modal ${cx('messages-clear-modal')}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={`messages-create-header ${cx('messages-clear-modal-header')}`}>
              <div>
                <span className="messages-create-eyebrow">Conversation Action</span>
                <h2>
                  {clearOrDeleteModal === 'clear'
                    ? 'Clear messages and calls?'
                    : clearOrDeleteModal === 'delete-channel'
                      ? 'Delete this channel for everyone?'
                      : 'Delete chat for you?'}
                </h2>
                <p className="modal-copy">
                  {clearOrDeleteModal === 'clear'
                    ? 'This removes your messages and call history in this chat for you only.'
                    : clearOrDeleteModal === 'delete-channel'
                      ? 'This permanently deletes the channel, its messages, reactions, and call history for all members.'
                      : 'This removes the conversation from your sidebar.'}
                </p>
              </div>
              <button
                type="button"
                className="close-modal"
                aria-label="Close modal"
                onClick={() => setClearOrDeleteModal(null)}
              >
                ×
              </button>
            </div>

            <div className={cx('messages-clear-actions')}>
              <button
                type="button"
                className="outline-button messages-clear-cancel"
                style={{ width: 'auto', color: 'inherit' }}
                onClick={() => setClearOrDeleteModal(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`primary-button messages-clear-confirm ${clearOrDeleteModal !== 'clear' ? 'messages-clear-delete-confirm' : 'messages-clear-history-confirm'}`}
                onClick={async () => {
                  const id = activeConversation.id;
                  const mode = clearOrDeleteModal;
                  setClearOrDeleteModal(null);
                  if (mode === 'clear') {
                    await clearConversation(id);
                  } else if (mode === 'delete-channel') {
                    await deleteChannel(id);
                  } else {
                    await deleteConversation(id);
                  }
                }}
              >
                {clearOrDeleteModal === 'clear'
                  ? 'Clear History'
                  : clearOrDeleteModal === 'delete-channel'
                    ? 'Delete Channel'
                    : 'Delete Chat'}
              </button>
            </div>
          </div>
        </div>
      )}

      {addChannelMembersOpen && isActiveChannel && activeConversation && canDeleteActiveChannel && (
        <div className="modal-backdrop" onClick={() => setAddChannelMembersOpen(false)}>
          <form
            className={`modal messages-create-modal messages-channel-create-modal messages-chat-create-modal ${cx('messages-add-members-modal')}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="messages-add-channel-members-title"
            onClick={(event) => event.stopPropagation()}
            onSubmit={async (event) => {
              event.preventDefault();
              if (!selectedChannelMemberUids.length || addingChannelMembers) return;
              setAddingChannelMembers(true);
              const success = await addConversationMembers(
                activeConversation.id,
                selectedChannelMemberUids
              );
              setAddingChannelMembers(false);
              if (success) {
                setAddChannelMembersOpen(false);
                setSelectedChannelMemberUids([]);
              }
            }}
          >
            <div className="messages-create-header">
              <div>
                <span className="messages-create-eyebrow">Channel Members</span>
                <h2 id="messages-add-channel-members-title">Add members</h2>
                <p className="modal-copy">
                  Select accepted members of this channel&apos;s project to add.
                </p>
              </div>
              <button
                type="button"
                className="close-modal"
                aria-label="Close add members dialog"
                onClick={() => setAddChannelMembersOpen(false)}
              >
                ×
              </button>
            </div>

            <section className={cx('messages-create-member-picker')} aria-label="Choose channel members">
              <div className={cx('messages-create-member-heading')}>
                <div className={cx('messages-create-member-heading-copy')}>
                  <strong>Project members</strong>
                  <span>Select accepted members to add</span>
                </div>
                <span className={cx('messages-create-member-count')}>
                  {selectedChannelMemberUids.length} selected
                </span>
              </div>

              <label className={cx('messages-create-member-search')}>
                <Search size={16} aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search project members"
                  placeholder="Search project members"
                  value={channelMemberSearch}
                  onChange={(event) => setChannelMemberSearch(event.target.value)}
                />
              </label>

              <div className={cx('messages-member-list')}>
                {filteredAddableChannelMembers.length ? (
                  filteredAddableChannelMembers.map((member) => {
                    const selected = selectedChannelMemberUids.includes(member.firebaseUid);
                    return (
                      <label
                        key={member.firebaseUid}
                        className={`messages-member-option ${selected ? 'selected' : ''}`}
                      >
                        <PersonAvatar
                          person={{
                            name: member.name,
                            initials: member.initials,
                            tone: member.tone,
                            firebaseUid: member.firebaseUid,
                            email: member.email,
                            profileImage: member.profileImage
                          } as Partial<import('../../types/dashboard').ProjectMember>}
                          className="messages-create-avatar"
                          size={30}
                        />
                        <span className={cx('messages-member-name')}>{member.name}</span>
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => setSelectedChannelMemberUids((previous) =>
                            selected
                              ? previous.filter((uid) => uid !== member.firebaseUid)
                              : [...previous, member.firebaseUid]
                          )}
                        />
                      </label>
                    );
                  })
                ) : (
                  <p className={cx('messages-list-empty')}>
                    {channelMemberSearch.trim()
                      ? 'No matching project members.'
                      : 'Everyone in this project is already in the channel.'}
                  </p>
                )}
              </div>
            </section>

            <div className={cx('messages-clear-actions')}>
              <button
                type="button"
                className="outline-button messages-clear-cancel"
                style={{ width: 'auto', color: 'inherit' }}
                onClick={() => setAddChannelMembersOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="primary-button messages-chat-create-submit"
                disabled={!selectedChannelMemberUids.length || addingChannelMembers}
              >
                {addingChannelMembers
                  ? 'Adding...'
                  : selectedChannelMemberUids.length
                    ? `Add ${selectedChannelMemberUids.length} ${selectedChannelMemberUids.length === 1 ? 'member' : 'members'}`
                    : 'Add members'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* In-App Attachment Viewer Modal (replaces window.open) */}
      {viewerAttachment && (
        <div
          className={cx('message-attachment-viewer-backdrop')}
          onClick={() => setViewerAttachment(null)}
        >
          <div
            className={cx('message-attachment-viewer')}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={cx('message-attachment-viewer-header')}>
              <h2>{viewerAttachment.fileName || viewerAttachment.name || 'Attachment'}</h2>
              <div className={cx('message-attachment-viewer-actions')}>
                {(viewerAttachment.dataUrl || viewerAttachment.url) && (
                  <a
                    className={cx('message-attachment-save')}
                    href={viewerAttachment.dataUrl || viewerAttachment.url}
                    download={viewerAttachment.fileName || viewerAttachment.name || 'attachment'}
                  >
                    Download
                  </a>
                )}
                <button
                  type="button"
                  className={cx('message-attachment-close')}
                  onClick={() => setViewerAttachment(null)}
                >
                  Close
                </button>
              </div>
            </div>
            <div className={cx('message-attachment-viewer-content')}>
              {(() => {
                const src = viewerAttachment.dataUrl || viewerAttachment.url || '';
                const mime = (viewerAttachment.mimeType || viewerAttachment.type || '').toLowerCase();
                const name = viewerAttachment.fileName || viewerAttachment.name || 'Attachment';
                if (mime.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(name)) {
                  return <img src={src} alt={name} />;
                }
                if (mime.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(name)) {
                  return <video src={src} controls />;
                }
                if (mime.startsWith('audio/')) {
                  return <audio src={src} controls />;
                }
                return (
                  <div style={{ color: '#F4F4F5', textAlign: 'center', padding: '24px' }}>
                    <FileTypeIcon fileName={name} mimeType={mime} size={48} />
                    <p style={{ marginTop: '12px' }}>{name}</p>
                    <small style={{ color: '#A1A1AA' }}>
                      {formatFileSize(viewerAttachment.size)} · Click Download to save locally
                    </small>
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

export default Messages;
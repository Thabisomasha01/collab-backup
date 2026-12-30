import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useDashboard } from '../../context/DashboardContext';
import { useMessagesCall } from '../../context/messagesCallShared';
import { CALL_AUDIO_STOP_EVENT } from '../../services/callAudioEvents';

const RINGTONE_URL = new URL('../../../../images/microsoft_ringtone.mp3', import.meta.url).href;
const RINGBACK_ON_MS = 2000;
const RINGBACK_OFF_MS = 3000;
const RINGBACK_CYCLE_MS = RINGBACK_ON_MS + RINGBACK_OFF_MS;
const RINGBACK_VOLUME = 0.14;

export const CallRingtone: React.FC = () => {
  const { authReady, firebaseUser, collabSettings } = useDashboard();
  const { activeCall, incomingCall } = useMessagesCall();
  const [pageVisible, setPageVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const ringbackTimerRef = useRef<number | null>(null);
  const ringbackNodesRef = useRef<{
    osc1: OscillatorNode;
    osc2: OscillatorNode;
    gain: GainNode;
  } | null>(null);
  const ringbackActiveRef = useRef(false);
  const blockedRef = useRef(false);
  const shouldRingRef = useRef(false);
  const ringModeRef = useRef<'incoming' | 'outgoing' | 'none'>('none');
  const transitionRef = useRef(new Map<string, string>());
  const tabIdRef = useRef('');

  const currentUid = firebaseUser?.uid || '';
  const ringCall = incomingCall || activeCall?.call || null;
  const isIncoming = Boolean(incomingCall);
  const selfParticipant = ringCall?.participants.find(
    (participant) => participant.firebaseUid === currentUid
  );
  const otherParticipants = (ringCall?.participants || []).filter(
    (participant) => participant.firebaseUid !== currentUid
  );
  const hasRingingParticipant =
    otherParticipants.length > 0
      ? otherParticipants.some((participant) => participant.status === 'ringing')
      : ringCall?.status === 'ringing';
  const ringMode: 'incoming' | 'outgoing' | 'none' = !ringCall ||
    ringCall.status !== 'ringing' ||
    !collabSettings.soundNotifs ||
    !pageVisible
    ? 'none'
    : isIncoming
      ? selfParticipant?.status === 'ringing'
        ? 'incoming'
        : 'none'
      : activeCall?.isOutgoing && hasRingingParticipant
        ? 'outgoing'
        : 'none';
  const shouldRing = ringMode !== 'none';

  const ensureAudio = useCallback(() => {
    if (audioRef.current) return audioRef.current;
    const audio = new Audio(RINGTONE_URL);
    audio.loop = true;
    audio.volume = 0.85;
    audio.preload = 'auto';
    audioRef.current = audio;
    return audio;
  }, []);

  const ensureAudioContext = useCallback(() => {
    if (typeof window === 'undefined') return null;
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      return audioCtxRef.current;
    }
    const AudioContextCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextCtor) return null;
    try {
      const ctx = new AudioContextCtor();
      audioCtxRef.current = ctx;
      return ctx;
    } catch {
      return null;
    }
  }, []);

  const stopIncomingAudio = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // Audio can be unavailable while the page is shutting down.
    }
  }, []);

  const stopRingbackNodes = useCallback(() => {
    const nodes = ringbackNodesRef.current;
    ringbackNodesRef.current = null;
    if (!nodes) return;
    try {
      const ctx = audioCtxRef.current;
      if (ctx && ctx.state === 'running') {
        const now = ctx.currentTime;
        nodes.gain.gain.cancelScheduledValues(now);
        nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, now);
        nodes.gain.gain.linearRampToValueAtTime(0.0001, now + 0.03);
        nodes.osc1.stop(now + 0.04);
        nodes.osc2.stop(now + 0.04);
      } else {
        nodes.osc1.stop();
        nodes.osc2.stop();
      }
    } catch {
      // Oscillators may already be stopped.
    }
    try {
      nodes.osc1.disconnect();
      nodes.osc2.disconnect();
      nodes.gain.disconnect();
    } catch {
      // Ignore disconnect errors during teardown.
    }
  }, []);

  const stopRingback = useCallback(() => {
    ringbackActiveRef.current = false;
    if (ringbackTimerRef.current !== null) {
      window.clearInterval(ringbackTimerRef.current);
      ringbackTimerRef.current = null;
    }
    stopRingbackNodes();
  }, [stopRingbackNodes]);

  const stopAudio = useCallback(() => {
    blockedRef.current = false;
    stopIncomingAudio();
    stopRingback();
  }, [stopIncomingAudio, stopRingback]);

  const playIncomingAudio = useCallback(() => {
    stopRingback();
    const audio = ensureAudio();
    audio.loop = true;
    audio.volume = 0.85;
    try {
      void audio.play().then(
        () => {
          blockedRef.current = false;
        },
        (error: unknown) => {
          blockedRef.current = true;
          const errorName = error instanceof Error ? error.name : '';
          if (errorName && errorName !== 'NotAllowedError' && errorName !== 'AbortError') {
            console.warn('[call-audio] ringtone playback failed', { errorName });
          }
        }
      );
    } catch {
      blockedRef.current = true;
    }
  }, [ensureAudio, stopRingback]);

  const triggerRingbackBurst = useCallback(() => {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const scheduleBurst = (audioCtx: AudioContext) => {
      stopRingbackNodes();

      const now = audioCtx.currentTime;
      const durationSec = RINGBACK_ON_MS / 1000;
      const osc1 = audioCtx.createOscillator();
      const osc2 = audioCtx.createOscillator();
      const gain = audioCtx.createGain();

      // Classic caller ringback dual-tone (440 Hz + 480 Hz)
      osc1.type = 'sine';
      osc2.type = 'sine';
      osc1.frequency.setValueAtTime(440, now);
      osc2.frequency.setValueAtTime(480, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(RINGBACK_VOLUME, now + 0.035);
      gain.gain.setValueAtTime(RINGBACK_VOLUME, now + durationSec - 0.045);
      gain.gain.linearRampToValueAtTime(0.0001, now + durationSec);

      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(audioCtx.destination);

      ringbackNodesRef.current = { osc1, osc2, gain };
      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + durationSec + 0.02);
      osc2.stop(now + durationSec + 0.02);
      osc1.onended = () => {
        if (ringbackNodesRef.current?.osc1 === osc1) {
          ringbackNodesRef.current = null;
          try {
            osc1.disconnect();
            osc2.disconnect();
            gain.disconnect();
          } catch {
            // Ignore disconnect errors after natural completion.
          }
        }
      };
      blockedRef.current = false;
    };

    if (ctx.state === 'suspended') {
      void ctx.resume().then(
        () => {
          blockedRef.current = false;
          if (ringbackActiveRef.current && ringModeRef.current === 'outgoing' && ctx.state === 'running') {
            scheduleBurst(ctx);
          }
        },
        () => {
          blockedRef.current = true;
        }
      );
      return;
    }

    scheduleBurst(ctx);
  }, [ensureAudioContext, stopRingbackNodes]);

  const playRingback = useCallback(() => {
    stopIncomingAudio();
    if (ringbackActiveRef.current) return;
    ringbackActiveRef.current = true;
    triggerRingbackBurst();
    ringbackTimerRef.current = window.setInterval(() => {
      if (!ringbackActiveRef.current || ringModeRef.current !== 'outgoing') {
        stopRingback();
        return;
      }
      triggerRingbackBurst();
    }, RINGBACK_CYCLE_MS);
  }, [stopIncomingAudio, stopRingback, triggerRingbackBurst]);

  const playForCurrentMode = useCallback((mode: 'incoming' | 'outgoing' | 'none') => {
    if (mode === 'incoming') {
      playIncomingAudio();
    } else if (mode === 'outgoing') {
      playRingback();
    } else {
      stopAudio();
    }
  }, [playIncomingAudio, playRingback, stopAudio]);

  useEffect(() => {
    const handleVisibilityChange = () => setPageVisible(document.visibilityState === 'visible');
    const handlePageHide = () => setPageVisible(false);
    const handlePageShow = () => setPageVisible(document.visibilityState === 'visible');
    const handleStopAudio = () => stopAudio();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener(CALL_AUDIO_STOP_EVENT, handleStopAudio);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener(CALL_AUDIO_STOP_EVENT, handleStopAudio);
    };
  }, [stopAudio]);

  useEffect(() => {
    if (!tabIdRef.current) {
      tabIdRef.current = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
  }, []);

  useEffect(() => {
    shouldRingRef.current = shouldRing;
    ringModeRef.current = ringMode;
  }, [ringMode, shouldRing]);

  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    const unlockAudio = () => {
      const ctx = ensureAudioContext();
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().then(
          () => {
            if (ringModeRef.current === 'outgoing' && !ringbackNodesRef.current) {
              if (ringbackActiveRef.current) {
                triggerRingbackBurst();
              } else {
                playRingback();
              }
            }
          },
          () => {
            // AudioContext resume can still be rejected if blocked by policy.
          }
        );
      }

      const audio = ensureAudio();
      if (!audio.paused || shouldRingRef.current) {
        if (shouldRingRef.current) playForCurrentMode(ringModeRef.current);
        return;
      }
      audio.muted = true;
      void audio.play().then(
        () => {
          audio.pause();
          audio.currentTime = 0;
          audio.muted = false;
          blockedRef.current = false;
          if (shouldRingRef.current) playForCurrentMode(ringModeRef.current);
        },
        () => {
          audio.muted = false;
        }
      );
    };
    document.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
    document.addEventListener('keydown', unlockAudio, { capture: true, passive: true });
    return () => {
      document.removeEventListener('pointerdown', unlockAudio, true);
      document.removeEventListener('keydown', unlockAudio, true);
    };
  }, [
    authReady,
    ensureAudio,
    ensureAudioContext,
    firebaseUser,
    playForCurrentMode,
    playRingback,
    triggerRingbackBurst
  ]);

  useEffect(() => {
    const callId = ringCall?.callId || '';
    const selfStatus = selfParticipant?.status || '';
    const transition = `${ringCall?.status || ''}:${selfStatus}:${ringMode}:${ringCall?.ringExpiresAt || ''}`;
    if (callId && transitionRef.current.get(callId) !== transition) {
      transitionRef.current.set(callId, transition);
      console.info('[call-state]', {
        callId,
        event: 'ringtone-state',
        status: ringCall?.status,
        ringMode,
        ring_expires_at: ringCall?.ringExpiresAt
      });
    }

    if (!shouldRing || !callId) {
      stopAudio();
      return;
    }

    const leaseKey = `collab.call.ringtone.${callId}`;
    const claimLease = () => {
      try {
        const existing = JSON.parse(localStorage.getItem(leaseKey) || 'null') as
          | { owner?: unknown; expiresAt?: unknown }
          | null;
        if (existing && existing.owner !== tabIdRef.current && Number(existing.expiresAt) > Date.now()) {
          return false;
        }
        localStorage.setItem(leaseKey, JSON.stringify({
          owner: tabIdRef.current,
          expiresAt: Date.now() + 7000
        }));
        return JSON.parse(localStorage.getItem(leaseKey) || 'null')?.owner === tabIdRef.current;
      } catch {
        return true;
      }
    };
    const releaseLease = () => {
      try {
        const existing = JSON.parse(localStorage.getItem(leaseKey) || 'null') as
          | { owner?: unknown }
          | null;
        if (existing?.owner === tabIdRef.current) localStorage.removeItem(leaseKey);
      } catch {
        // Storage can be unavailable in private browsing contexts.
      }
    };

    if (!claimLease()) {
      stopAudio();
      return;
    }

    playForCurrentMode(ringMode);
    const leaseTimer = window.setInterval(() => {
      if (!claimLease()) stopAudio();
    }, 2500);
    return () => {
      window.clearInterval(leaseTimer);
      releaseLease();
      stopAudio();
    };
  }, [
    playForCurrentMode,
    ringCall?.callId,
    ringCall?.ringExpiresAt,
    ringCall?.status,
    ringMode,
    selfParticipant?.status,
    shouldRing,
    stopAudio
  ]);

  useEffect(() => () => {
    shouldRingRef.current = false;
    ringModeRef.current = 'none';
    stopAudio();
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      void audioCtxRef.current.close().catch(() => {});
    }
    audioCtxRef.current = null;
  }, [stopAudio]);

  return null;
};
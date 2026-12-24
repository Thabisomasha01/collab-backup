import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useDashboard } from '../../context/DashboardContext';
import { useMessagesCall } from '../../context/messagesCallShared';
import { CALL_AUDIO_STOP_EVENT } from '../../services/callAudioEvents';

const RINGTONE_URL = new URL('../../../../images/microsoft_ringtone.mp3', import.meta.url).href;

export const CallRingtone: React.FC = () => {
  const { authReady, firebaseUser, collabSettings } = useDashboard();
  const { activeCall, incomingCall } = useMessagesCall();
  const [pageVisible, setPageVisible] = useState(
    () => typeof document === 'undefined' || document.visibilityState === 'visible'
  );
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blockedRef = useRef(false);
  const shouldRingRef = useRef(false);
  const transitionRef = useRef(new Map<string, string>());
  const tabIdRef = useRef('');

  const currentUid = firebaseUser?.uid || '';
  const ringCall = incomingCall || activeCall?.call || null;
  const isIncoming = Boolean(incomingCall);
  const expiresAt = ringCall?.ringExpiresAt ? Date.parse(ringCall.ringExpiresAt) : 0;
  const selfParticipant = ringCall?.participants.find(
    (participant) => participant.firebaseUid === currentUid
  );
  const hasRingingParticipant = Boolean(
    ringCall?.participants.some((participant) => participant.status === 'ringing')
  );
  const shouldRing = Boolean(
    ringCall &&
      ringCall.status === 'ringing' &&
      Number.isFinite(expiresAt) &&
      collabSettings.soundNotifs &&
      pageVisible &&
      (isIncoming ? selfParticipant?.status === 'ringing' : activeCall?.isOutgoing && hasRingingParticipant)
  );

  const ensureAudio = useCallback(() => {
    if (audioRef.current) return audioRef.current;
    const audio = new Audio(RINGTONE_URL);
    audio.loop = true;
    audio.volume = 0.85;
    audio.preload = 'auto';
    audioRef.current = audio;
    return audio;
  }, []);

  const stopAudio = useCallback(() => {
    const audio = audioRef.current;
    blockedRef.current = false;
    if (!audio) return;
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // Audio can be unavailable while the page is shutting down.
    }
  }, []);

  const playAudio = useCallback(() => {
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
  }, [ensureAudio]);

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
  }, [shouldRing]);

  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    const unlockAudio = () => {
      const audio = ensureAudio();
      if (!audio.paused || shouldRingRef.current) {
        if (shouldRingRef.current) playAudio();
        return;
      }
      audio.muted = true;
      void audio.play().then(
        () => {
          audio.pause();
          audio.currentTime = 0;
          audio.muted = false;
          blockedRef.current = false;
          if (shouldRingRef.current) playAudio();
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
  }, [authReady, ensureAudio, firebaseUser, playAudio]);

  useEffect(() => {
    const callId = ringCall?.callId || '';
    const selfStatus = selfParticipant?.status || '';
    const transition = `${ringCall?.status || ''}:${selfStatus}:${ringCall?.ringExpiresAt || ''}`;
    if (callId && transitionRef.current.get(callId) !== transition) {
      transitionRef.current.set(callId, transition);
      console.info('[call-state]', {
        callId,
        event: 'ringtone-state',
        status: ringCall?.status,
        ring_expires_at: ringCall?.ringExpiresAt
      });
    }

    if (!shouldRing || !callId || Date.now() >= expiresAt) {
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

    playAudio();
    const leaseTimer = window.setInterval(() => {
      if (!claimLease()) stopAudio();
    }, 2500);
    const expiryTimer = window.setTimeout(
      stopAudio,
      Math.min(Math.max(0, expiresAt - Date.now()), 2147483647)
    );

    return () => {
      window.clearInterval(leaseTimer);
      window.clearTimeout(expiryTimer);
      releaseLease();
      stopAudio();
    };
  }, [expiresAt, playAudio, ringCall?.callId, ringCall?.ringExpiresAt, ringCall?.status, selfParticipant?.status, shouldRing, stopAudio]);

  useEffect(() => () => {
    shouldRingRef.current = false;
    stopAudio();
  }, [stopAudio]);

  return null;
};
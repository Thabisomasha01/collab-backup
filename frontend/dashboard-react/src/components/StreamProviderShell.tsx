import React, { useEffect, useState, type ReactNode } from 'react';
import {
  StreamVideo,
  StreamVideoClient
} from '@stream-io/video-react-sdk';
import '@stream-io/video-react-sdk/dist/css/styles.css';
import { api } from '../services/api';

const pendingClientDisconnects = new Map<string, ReturnType<typeof setTimeout>>();
const disconnectedClientKeys = new Set<string>();

interface StreamProviderShellProps {
  uid: string | null;
  name: string;
  children: ReactNode;
}

export const StreamProviderShell: React.FC<StreamProviderShellProps> = ({
  uid,
  name,
  children
}) => {
  const [client, setClient] = useState<StreamVideoClient | null>(null);
  const nameRef = React.useRef(name);

  useEffect(() => {
    nameRef.current = name;
  }, [name]);

  useEffect(() => {
    if (!uid) return;

    const apiKey = String(import.meta.env.VITE_STREAM_API_KEY || '').trim();
    if (!apiKey) {
      console.warn('[stream-video] VITE_STREAM_API_KEY is not configured');
      return;
    }

    let cancelled = false;
    const clientKey = `${apiKey}:${uid}`;
    const pendingDisconnect = pendingClientDisconnects.get(uid);
    if (pendingDisconnect) {
      clearTimeout(pendingDisconnect);
      pendingClientDisconnects.delete(uid);
    }

    const tokenProvider = async () => {
      const data = await api.post('/calls/token');
      if (typeof data.token !== 'string' || !data.token) {
        throw new Error('Stream call token response was invalid');
      }
      return data.token;
    };
    const user = { id: uid, name: nameRef.current };
    const videoClient = StreamVideoClient.getOrCreateInstance({
      apiKey,
      user,
      options: {
        clientEventsReportingEnabled: false,
        locationHintTimeout: 5000,
        locationHintMaxAttempts: 1
      },
      tokenProvider
    });
    if (disconnectedClientKeys.delete(clientKey)) {
      void videoClient.connectUser(user, tokenProvider).catch((error: unknown) => {
        console.error('[stream-video] Failed to reconnect the client:', error);
      });
    }

    void Promise.resolve().then(() => {
      if (!cancelled) setClient(videoClient);
    });

    return () => {
      cancelled = true;
      setClient(null);
      const timer = setTimeout(() => {
        pendingClientDisconnects.delete(uid);
        disconnectedClientKeys.add(clientKey);
        void videoClient.disconnectUser();
      }, 0);
      pendingClientDisconnects.set(uid, timer);
    };
  }, [uid]);

  if (!client) return <>{children}</>;
  return <StreamVideo client={client}>{children}</StreamVideo>;
};

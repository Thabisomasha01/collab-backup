import React, { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  StreamVideo,
  StreamVideoClient
} from '@stream-io/video-react-sdk';
import '@stream-io/video-react-sdk/dist/css/styles.css';
import { firebaseAuth } from '../services/firebase';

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

  const getAuthHeader = useCallback(async () => {
    const user = firebaseAuth.currentUser;
    if (!user) throw new Error('Stream authentication is unavailable.');
    const token = await user.getIdToken(false);
    return `Bearer ${token}`;
  }, []);

  useEffect(() => {
    if (!uid) return;

    const apiKey = String(import.meta.env.VITE_STREAM_API_KEY || '').trim();
    if (!apiKey) {
      console.warn('[stream-video] VITE_STREAM_API_KEY is not configured');
      return;
    }

    let cancelled = false;
    const videoClient = new StreamVideoClient({
      apiKey,
      user: { id: uid, name },
      tokenProvider: async () => {
        const authHeader = await getAuthHeader();
        const response = await fetch('/api/calls/token', {
          method: 'POST',
          headers: {
            Authorization: authHeader,
            'Content-Type': 'application/json'
          }
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => null);
          throw new Error(payload?.error || 'Failed to fetch Stream call token');
        }
        const data = await response.json();
        if (typeof data.token !== 'string' || !data.token) {
          throw new Error('Stream call token response was invalid');
        }
        return data.token;
      }
    });

    void Promise.resolve().then(() => {
      if (!cancelled) setClient(videoClient);
    });

    return () => {
      cancelled = true;
      setClient(null);
      void videoClient.disconnectUser();
    };
  }, [getAuthHeader, name, uid]);

  if (!client) return <>{children}</>;
  return <StreamVideo client={client}>{children}</StreamVideo>;
};

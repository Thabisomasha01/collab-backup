import { initializeApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  browserSessionPersistence,
  initializeAuth
} from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyAjQOsgPTgrc3VyNxx58UppAbm7JvP1Vuo',
  authDomain: 'collab-5a8c2.firebaseapp.com',
  projectId: 'collab-5a8c2',
  storageBucket: 'collab-5a8c2.firebasestorage.app',
  messagingSenderId: '936144338981',
  appId: '1:936144338981:web:906ae3373266e523667fcc'
};

export const firebaseApp = initializeApp(firebaseConfig);
export const firebaseAuth = initializeAuth(firebaseApp, {
  persistence: browserSessionPersistence,
  popupRedirectResolver: browserPopupRedirectResolver
});
export const firestoreDb = getFirestore(firebaseApp);

const DEFAULT_RENDER_API_BASE_URL = 'https://collab-backup-backend.onrender.com';

const configuredApiBaseUrl =
  import.meta.env.VITE_API_BASE_URL?.trim() || window.COLLAB_API_BASE_URL?.trim();

export const apiBaseUrl = (configuredApiBaseUrl || DEFAULT_RENDER_API_BASE_URL).replace(/\/+$/, '');

export async function markCurrentUserOffline(options?: {
  keepalive?: boolean;
  socketId?: string | null;
  token?: string | null;
}): Promise<void> {
  const user = firebaseAuth.currentUser;
  const authToken = options?.token || (user ? await user.getIdToken() : '');
  if (!authToken) return;
  const bodyPayload: { isOnline: false; socketId?: string } = { isOnline: false };
  if (options?.socketId) {
    bodyPayload.socketId = options.socketId;
  }
  const response = await fetch(`${apiBaseUrl}/api/messages/presence`, {
    method: 'POST',
    keepalive: options?.keepalive ?? true,
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(bodyPayload)
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.message || 'Presence could not be updated.');
  }
}


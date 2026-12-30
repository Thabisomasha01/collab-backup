/// <reference types="vite/client" />

export interface SocketIoClient {
  id?: string;
  connected: boolean;
  auth: Record<string, unknown>;
  active?: boolean;
  io: {
    on: (event: string, fn: (...args: unknown[]) => void) => void;
  };
  connect: () => void;
  disconnect: () => void;
  emit: (event: string, ...args: unknown[]) => void;
  on: (event: string, fn: (...args: unknown[]) => void) => void;
  off: (event: string, fn?: (...args: unknown[]) => void) => void;
}

export interface MeteredMeetingInstance {
  join?: (options: Record<string, unknown>) => Promise<void>;
  leaveMeeting?: () => Promise<void>;
  on?: (event: string, handler: (...args: unknown[]) => void) => void;
  startAudio?: () => Promise<void>;
  stopAudio?: () => Promise<void>;
  startVideo?: () => Promise<void>;
  stopVideo?: () => Promise<void>;
  [key: string]: unknown;
}

declare global {
  interface ImportMetaEnv {
    readonly VITE_API_BASE_URL?: string;
    readonly VITE_STREAM_API_KEY?: string;
  }

  interface Window {
    COLLAB_API_BASE_URL?: string;
    webkitAudioContext?: typeof AudioContext;
    io?: (url: string, opts?: Record<string, unknown>) => SocketIoClient;
    Metered?: {
      Meeting: new () => MeteredMeetingInstance;
    };
  }
}

export {};

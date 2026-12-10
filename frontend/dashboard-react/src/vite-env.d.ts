/// <reference types="vite/client" />

declare global {
  interface ImportMetaEnv {
    readonly VITE_API_BASE_URL?: string;
  }

  interface Window {
    COLLAB_API_BASE_URL?: string;
    io?: (url: string, opts?: Record<string, unknown>) => any;
    Metered?: {
      Meeting: new () => any;
    };
  }
}

export {};

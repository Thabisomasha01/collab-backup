import { signOut } from 'firebase/auth';
import { apiBaseUrl, firebaseAuth, markCurrentUserOffline } from './firebase';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyApiResponse = any;

export interface ApiErrorPayload {
  code?: string;
  message?: string;
  error?: unknown;
  data?: unknown;
  details?: unknown;
  [key: string]: unknown;
}

interface ApiErrorInfo {
  code: string | null;
  message: string;
  details: unknown;
}

function getApiErrorInfo(payload: unknown): ApiErrorInfo {
  const records: Record<string, unknown>[] = [];
  const pending: unknown[] = [payload];
  const seen = new Set<object>();

  while (pending.length && records.length < 12) {
    const value = pending.shift();
    if (!value || typeof value !== 'object' || Array.isArray(value) || seen.has(value)) continue;
    seen.add(value);
    const record = value as Record<string, unknown>;
    records.push(record);
    for (const key of ['error', 'data', 'details', 'errors']) {
      const nested = record[key];
      if (Array.isArray(nested)) pending.push(...nested);
      else if (nested && typeof nested === 'object') pending.push(nested);
    }
  }

  const firstString = (keys: string[]) => {
    for (const record of records) {
      for (const key of keys) {
        const value = record[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
      }
    }
    return '';
  };
  let details: unknown;
  for (const record of records) {
    if (record.details !== undefined) {
      details = record.details;
      break;
    }
    if (record.errors !== undefined) {
      details = record.errors;
      break;
    }
  }

  return {
    code: firstString(['code']) || null,
    message: firstString(['message', 'detail', 'error_description', 'title']) ||
      firstString(['error']),
    details
  };
}

const AUTHENTICATION_ERROR_CODES = new Set([
  'INVALID_TOKEN',
  'INVALID_ID_TOKEN',
  'TOKEN_EXPIRED',
  'TOKEN_REVOKED',
  'SESSION_EXPIRED'
]);

function isAuthenticationError(code: string | null): boolean {
  return Boolean(code && AUTHENTICATION_ERROR_CODES.has(code.trim().toUpperCase()));
}

export class ApiError extends Error {
  status: number;
  code: string | null;
  payload: unknown;
  details: unknown;

  constructor(message: string, status: number, payload: unknown = null) {
    super(message);
    this.name = 'ApiError';
    const errorInfo = getApiErrorInfo(payload);
    this.status = status;
    this.code = errorInfo.code;
    this.payload = payload;
    this.details = errorInfo.details;
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  retryUnauthorized?: boolean;
}

async function request<T = AnyApiResponse>(
  path: string,
  { method = 'GET', body, retryUnauthorized = true }: RequestOptions = {}
): Promise<T> {
  const user = firebaseAuth.currentUser;
  if (!user) {
    throw new ApiError('Please sign in to continue.', 401);
  }

  const token = await user.getIdToken(false);
  let response: Response;

  const fetchOptions: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  };

  try {
    response = await fetch(`${apiBaseUrl}/api${path}`, fetchOptions);
  } catch (error) {
    throw new ApiError(
      'Unable to connect to Collab. Check your connection and try again.',
      0,
      error
    );
  }

  let payload = (await response.json().catch(() => null)) as ApiErrorPayload | null;
  let errorInfo = getApiErrorInfo(payload);

  if (
    response.status === 401 &&
    retryUnauthorized &&
    isAuthenticationError(errorInfo.code)
  ) {
    try {
      const refreshedToken = await user.getIdToken(true);
      response = await fetch(`${apiBaseUrl}/api${path}`, {
        ...fetchOptions,
        headers: {
          ...fetchOptions.headers,
          Authorization: `Bearer ${refreshedToken}`
        }
      });
      payload = (await response.json().catch(() => null)) as ApiErrorPayload | null;
      errorInfo = getApiErrorInfo(payload);
    } catch (error) {
      throw new ApiError(
        'Unable to connect to Collab. Check your connection and try again.',
        0,
        error
      );
    }
  }

  if (!response.ok) {
    if (response.status === 401 && isAuthenticationError(errorInfo.code)) {
      try {
        await markCurrentUserOffline();
      } catch (error) {
        console.error('Unable to mark presence offline before expired-session sign-out:', error);
      }
      await signOut(firebaseAuth);
      window.location.replace('/auth/auth.html?mode=signin');
      throw new ApiError(
        errorInfo.message || 'Your session has expired. Please sign in again.',
        401,
        payload
      );
    }

    const message =
      errorInfo.message ||
      (response.status === 403
        ? "You don't have permission to access this resource."
        : 'The request could not be completed.');
    throw new ApiError(message, response.status, payload);
  }

  return payload as T;
}

export const api = {
  get: <T = AnyApiResponse>(path: string) => request<T>(path),
  post: <T = AnyApiResponse>(path: string, body?: unknown) =>
    request<T>(path, { method: 'POST', body }),
  put: <T = AnyApiResponse>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PUT', body }),
  patch: <T = AnyApiResponse>(path: string, body?: unknown) =>
    request<T>(path, { method: 'PATCH', body }),
  delete: <T = AnyApiResponse>(path: string, body?: unknown) =>
    request<T>(path, {
      method: 'DELETE',
      ...(body === undefined ? {} : { body })
    })
};

export { apiBaseUrl };

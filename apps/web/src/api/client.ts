import { CLIENT_ID_HEADER } from '@openboard/shared';

const CLIENT_ID_STORAGE_KEY = 'openboard.client-id';

let fallbackClientId: string | null = null;

/**
 * Returns the identifier of this browser session.
 *
 * The identifier is kept in sessionStorage: it survives a reload of the same
 * tab, and it is never shared with another tab of the same browser, so two tabs
 * do not mistake each other's work for their own.
 */
export function getClientId(): string {
  const storage = getSessionStorage();

  if (!storage) {
    fallbackClientId ??= generateClientId();
    return fallbackClientId;
  }

  try {
    const stored = storage.getItem(CLIENT_ID_STORAGE_KEY);
    if (stored) {
      return stored;
    }

    const created = generateClientId();
    storage.setItem(CLIENT_ID_STORAGE_KEY, created);
    return created;
  } catch {
    // Storage can be unavailable or full; the identifier still works for this page.
    fallbackClientId ??= generateClientId();
    return fallbackClientId;
  }
}

/**
 * Performs a mutating request, carrying the session identifier so the server
 * can attribute the change and the live-update frames back to this session.
 */
export function mutatingFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set(CLIENT_ID_HEADER, getClientId());
  return fetch(input, { ...init, headers });
}

function getSessionStorage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function generateClientId(): string {
  const cryptoApi = globalThis.crypto;

  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  // crypto.randomUUID is unavailable outside secure contexts, but a tailnet
  // served over plain HTTP still needs a stable identifier.
  if (typeof cryptoApi?.getRandomValues === 'function') {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

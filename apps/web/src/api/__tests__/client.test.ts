import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_ID_HEADER } from '@openboard/shared';
import { getClientId, mutatingFetch } from '../client.js';
import { FakeSessionStorage } from '../../test-support/session-storage.js';

const originalSessionStorage = globalThis.sessionStorage;

function useSessionStorage(storage: FakeSessionStorage): void {
  globalThis.sessionStorage = storage as unknown as Storage;
}

test('the session identifier survives a reload and differs between tabs', () => {
  try {
    const tabEntries = new Map<string, string>();
    useSessionStorage(new FakeSessionStorage(tabEntries));

    const first = getClientId();
    assert.ok(first.length > 0, 'a session must have an identifier');

    // A reload starts a fresh JavaScript context but keeps the tab's storage.
    useSessionStorage(new FakeSessionStorage(tabEntries));
    assert.equal(getClientId(), first, 'the identifier must survive a reload');

    // Another tab of the same browser has its own storage.
    useSessionStorage(new FakeSessionStorage());
    assert.notEqual(getClientId(), first, 'two tabs must not share an identifier');
  } finally {
    globalThis.sessionStorage = originalSessionStorage;
  }
});

test('mutating requests carry the session identifier', async () => {
  const originalFetch = globalThis.fetch;
  const captured: Array<{ url: string; headers: Headers; method: string }> = [];

  try {
    useSessionStorage(new FakeSessionStorage());
    const clientId = getClientId();

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.push({
        url: String(input),
        headers: new Headers(init?.headers),
        method: init?.method ?? 'GET',
      });
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    await mutatingFetch('/api/boards/board-1', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed' }),
    });

    assert.equal(captured.length, 1);
    assert.equal(captured[0]!.method, 'PATCH');
    assert.equal(captured[0]!.headers.get(CLIENT_ID_HEADER), clientId);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_ID_HEADER } from '@openboard/shared';
import { BoardAutosave } from '../autosave.js';
import { getClientId } from '../../api/client.js';
import { createTestCanvas } from '../../test-support/canvas.js';
import { FakeSessionStorage } from '../../test-support/session-storage.js';
import type { BoardDocument } from '@openboard/shared';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Holds a request open until the test releases it, so a save can be kept in
 * flight while the author keeps drawing.
 */
class SaveGate {
  private resolver!: (() => void) | null;

  wait(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.resolver = resolve;
    });
  }

  release(): void {
    this.resolver?.();
    this.resolver = null;
  }
}

interface CapturedRequest {
  url: string;
  method: string;
  headers: Headers;
  body: { document: BoardDocument; thumbnail?: string | null };
}

test('the autosave sends the session identifier with every save', async () => {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  const requests: CapturedRequest[] = [];

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;
    const clientId = getClientId();

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { controller, drawShape } = createTestCanvas();
    const autosave = new BoardAutosave({
      boardId: 'board-1',
      getController: () => controller,
      debounceMs: 0,
    });
    autosave.start();

    drawShape('shape:first');
    await delay(80);

    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.url, '/api/boards/board-1');
    assert.equal(requests[0]!.method, 'PATCH');
    assert.equal(requests[0]!.headers.get(CLIENT_ID_HEADER), clientId);
    assert.ok(requests[0]!.body.document.records['shape:first']);

    autosave.stop();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

test('a change made while a save is in flight is saved by a second request', async () => {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  const requests: CapturedRequest[] = [];
  const firstSave = new SaveGate();

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      });
      if (requests.length === 1) {
        await firstSave.wait();
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { controller, drawShape } = createTestCanvas();
    const autosave = new BoardAutosave({
      boardId: 'board-1',
      getController: () => controller,
      debounceMs: 0,
    });
    autosave.start();

    drawShape('shape:first');
    await delay(80);
    assert.equal(requests.length, 1);
    assert.ok(!requests[0]!.body.document.records['shape:second']);

    drawShape('shape:second');
    await delay(80);

    firstSave.release();
    await delay(80);

    assert.equal(requests.length, 2, 'the change made during the save must be saved again');
    assert.ok(
      requests[1]!.body.document.records['shape:second'],
      'the second save must carry the shape drawn during the first save',
    );

    autosave.stop();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

test('a change the server stored stops counting as pending', async () => {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch;

    const { controller, drawShape, shapeIds } = createTestCanvas();
    const autosave = new BoardAutosave({
      boardId: 'board-1',
      getController: () => controller,
      debounceMs: 0,
    });
    autosave.start();

    drawShape('shape:mine');
    await delay(80);

    controller.mergeRemoteDocument({ schemaVersion: 1, records: {} });

    assert.deepEqual(
      shapeIds(),
      [],
      'a change the server stored is no longer pending, so a remote document may replace it',
    );

    autosave.stop();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

test('a change the server rejected keeps counting as pending', async () => {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { message: 'Save rejected' } }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })) as unknown as typeof fetch;

    const { controller, drawShape, shapeIds } = createTestCanvas();
    const autosave = new BoardAutosave({
      boardId: 'board-1',
      getController: () => controller,
      debounceMs: 0,
    });
    autosave.start();

    drawShape('shape:mine');
    await delay(80);

    controller.mergeRemoteDocument({ schemaVersion: 1, records: {} });

    assert.deepEqual(
      shapeIds(),
      ['shape:mine'],
      'a change the server rejected must stay pending, so a remote document may not replace it',
    );

    autosave.stop();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

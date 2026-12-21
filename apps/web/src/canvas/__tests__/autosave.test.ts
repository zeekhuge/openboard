import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_ID_HEADER } from '@openboard/shared';
import { BoardAutosave, SAVE_RETRY_BASE_DELAY_MS, type SaveStatus } from '../autosave.js';
import { getClientId } from '../../api/client.js';
import { createRectangle, createTestCanvas } from '../../test-support/canvas.js';
import { FakeClock } from '../../test-support/clock.js';
import { FakeSessionStorage } from '../../test-support/session-storage.js';
import type { BoardDocument } from '@openboard/shared';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Holds a request open until the test releases it, so a save can be kept in
 * flight while the author keeps drawing.
 */
class SaveGate {
  private resolver: (() => void) | null = null;
  private released = false;

  wait(): Promise<void> {
    if (this.released) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.resolver = resolve;
    });
  }

  release(): void {
    this.released = true;
    this.resolver?.();
    this.resolver = null;
  }
}

/**
 * The page the autosave watches, as the browser hands it over.
 */
class FakePage extends EventTarget {
  visibilityState = 'visible';

  hide(): void {
    this.visibilityState = 'hidden';
    this.dispatchEvent(new Event('visibilitychange'));
  }

  close(): void {
    this.dispatchEvent(new Event('pagehide'));
  }
}

interface CapturedRequest {
  url: string;
  method: string;
  headers: Headers;
  rawBody: string;
  body: { document: BoardDocument; revision?: number };
  keepalive: boolean;
}

/**
 * The board the server holds, as it travels back with a revision conflict.
 */
function conflictingBoard(revision: number): string {
  return JSON.stringify({
    success: false,
    error: {
      code: 'REVISION_CONFLICT',
      message: 'The board changed.',
      details: {
        board: {
          metadata: {
            id: 'board-1',
            name: 'Board',
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
            favorite: false,
            revision,
          },
          document: {
            schemaVersion: 1,
            records: {
              'document:document': {
                typeName: 'document',
                id: 'document:document',
                name: '',
                meta: {},
                gridSize: 10,
              },
              'page:page': {
                typeName: 'page',
                id: 'page:page',
                name: 'Page 1',
                index: 'a1',
                meta: {},
              },
              'shape:theirs': createRectangle('shape:theirs'),
            },
          },
        },
      },
    },
  });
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
        rawBody: String(init?.body),
        body: JSON.parse(String(init?.body)),
        keepalive: init?.keepalive === true,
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

test('an autosave request carries no board preview', async () => {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  const requests: CapturedRequest[] = [];

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        rawBody: String(init?.body),
        body: JSON.parse(String(init?.body)),
        keepalive: init?.keepalive === true,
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
    const body = JSON.parse(requests[0]!.rawBody) as Record<string, unknown>;
    assert.ok(!Object.hasOwn(body, 'thumbnail'), 'an autosave must not carry a preview');
    assert.ok(!Object.hasOwn(body, 'preview'), 'an autosave must not carry a preview');
    assert.deepEqual(
      Object.keys(body).sort(),
      ['document'],
      'an autosave must carry the canvas document and nothing else',
    );

    autosave.stop();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

test('an autosave request is about the size of the canvas document alone', async () => {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  const requests: CapturedRequest[] = [];

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        rawBody: String(init?.body),
        body: JSON.parse(String(init?.body)),
        keepalive: init?.keepalive === true,
      });
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const shapeIds = Array.from({ length: 300 }, (_unused, index) => `shape:shape_${index}`);
    const { controller, drawShape } = createTestCanvas({ shapes: shapeIds });
    const autosave = new BoardAutosave({
      boardId: 'board-1',
      getController: () => controller,
      debounceMs: 0,
    });
    autosave.start();

    drawShape('shape:new');
    await delay(200);

    assert.equal(requests.length, 1);
    const documentBytes = JSON.stringify(requests[0]!.body.document).length;
    assert.ok(
      documentBytes > 50_000,
      `the canvas document must weigh something, got ${documentBytes} bytes`,
    );

    assert.ok(
      requests[0]!.rawBody.length <= documentBytes * 1.05,
      `the request must be about the size of the canvas document alone, got ${requests[0]!.rawBody.length} bytes for a document of ${documentBytes} bytes`,
    );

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
        rawBody: String(init?.body),
        body: JSON.parse(String(init?.body)),
        keepalive: init?.keepalive === true,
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

test('a save the server refuses as a conflict rebases onto the current board and is sent again', async () => {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  const requests: CapturedRequest[] = [];

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        rawBody: String(init?.body),
        body: JSON.parse(String(init?.body)),
        keepalive: init?.keepalive === true,
      });

      if (requests.length === 1) {
        return new Response(conflictingBoard(7), {
          status: 409,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response(JSON.stringify({ success: true, data: { metadata: { revision: 8 } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { controller, drawShape, shapeIds } = createTestCanvas();
    const autosave = new BoardAutosave({
      boardId: 'board-1',
      getController: () => controller,
      debounceMs: 0,
      revision: 5,
    });
    autosave.start();

    drawShape('shape:mine');
    await delay(120);

    assert.equal(requests.length, 2, 'the refused save must be sent again');
    assert.equal(
      requests[0]!.body.revision,
      5,
      'the save must declare the revision it is based on',
    );
    assert.equal(
      requests[1]!.body.revision,
      7,
      'the retried save must declare the revision the server holds',
    );
    assert.ok(
      requests[1]!.body.document.records['shape:mine'],
      "the author's unsaved work must survive the rebase",
    );
    assert.ok(
      requests[1]!.body.document.records['shape:theirs'],
      "the other writer's work must be merged into the retried save",
    );
    assert.deepEqual(shapeIds(), ['shape:mine', 'shape:theirs']);

    autosave.stop();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

test('a save that keeps being refused as a conflict is given up on', async () => {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  const requests: CapturedRequest[] = [];
  const errors: Error[] = [];
  const statuses: SaveStatus[] = [];

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        rawBody: String(init?.body),
        body: JSON.parse(String(init?.body)),
        keepalive: init?.keepalive === true,
      });

      return new Response(conflictingBoard(7), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { controller, drawShape } = createTestCanvas();
    const autosave = new BoardAutosave({
      boardId: 'board-1',
      getController: () => controller,
      debounceMs: 0,
      revision: 5,
      onStatusChange: (status) => statuses.push(status),
      onSaveError: (error) => errors.push(error),
    });
    autosave.start();

    drawShape('shape:mine');
    await delay(120);

    assert.equal(requests.length, 3, 'the save must be given up on after three attempts');
    assert.equal(errors.length, 1, 'the save must be reported as failed');
    assert.equal(
      statuses.at(-1),
      'error',
      'a conflict is not a network failure, so the save must not be waited on',
    );

    autosave.stop();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

/**
 * Runs an autosave against a captured request log and a clock the test drives.
 */
async function withAutosave(
  respond: (request: CapturedRequest) => Response | Promise<Response>,
  run: (context: {
    requests: CapturedRequest[];
    clock: FakeClock;
    page: FakePage;
    drawShape: (id: string) => void;
    statuses: SaveStatus[];
    errors: Error[];
    autosave: BoardAutosave;
  }) => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  const requests: CapturedRequest[] = [];

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request: CapturedRequest = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: new Headers(init?.headers),
        rawBody: String(init?.body),
        body: JSON.parse(String(init?.body)),
        keepalive: init?.keepalive === true,
      };
      requests.push(request);
      return respond(request);
    }) as typeof fetch;

    const clock = new FakeClock();
    const page = new FakePage();
    const statuses: SaveStatus[] = [];
    const errors: Error[] = [];
    const { controller, drawShape } = createTestCanvas();
    const autosave = new BoardAutosave({
      boardId: 'board-1',
      getController: () => controller,
      debounceMs: 0,
      schedule: clock.schedule,
      page,
      onStatusChange: (status) => statuses.push(status),
      onSaveError: (error) => errors.push(error),
    });
    autosave.start();

    await run({ requests, clock, page, drawShape, statuses, errors, autosave });
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
}

/**
 * The server refuses every save, as a link that is down does.
 */
function refusingServer(): Response {
  return new Response(JSON.stringify({ error: { message: 'The link is down' } }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('a save that failed is sent again', async () => {
  await withAutosave(
    () => {
      throw new Error('The connection was lost');
    },
    async ({ requests, clock, drawShape, statuses }) => {
      drawShape('shape:first');
      await delay(50);
      clock.advance(0);
      await delay(50);

      assert.equal(requests.length, 1, 'the first save must be sent');
      assert.equal(statuses.at(-1), 'unsaved', 'a failed save must not read as saved');

      clock.advance(SAVE_RETRY_BASE_DELAY_MS);
      await delay(50);

      assert.equal(requests.length, 2, 'a failed save must be sent again');
      assert.ok(
        requests[1]!.body.document.records['shape:first'],
        'the retry must carry the work that was not saved',
      );
    },
  );
});

test('the wait between retries grows', async () => {
  await withAutosave(
    () => refusingServer(),
    async ({ requests, clock, drawShape }) => {
      drawShape('shape:first');
      await delay(50);
      clock.advance(0);
      await delay(50);

      for (const wait of [1_000, 2_000, 4_000, 8_000, 16_000]) {
        clock.advance(wait);
        await delay(50);
      }

      const waits = clock.delays.filter((delayMs) => delayMs > 0);
      assert.deepEqual(
        waits,
        [1_000, 2_000, 4_000, 8_000, 16_000],
        'the wait before each retry must grow',
      );
      assert.equal(waits[0], SAVE_RETRY_BASE_DELAY_MS);

      for (let index = 1; index < waits.length; index++) {
        assert.ok(
          waits[index]! > waits[index - 1]!,
          'the wait before a retry must be longer than the one before it',
        );
      }

      assert.equal(requests.length, 6, 'the save must be sent six times before it is given up on');
    },
  );
});

test('a save that keeps failing is given up on and reported as failed', async () => {
  await withAutosave(
    () => refusingServer(),
    async ({ requests, clock, drawShape, statuses, errors }) => {
      drawShape('shape:first');
      await delay(50);
      clock.advance(0);
      await delay(50);

      const waits = [1_000, 2_000, 4_000, 8_000, 16_000];
      for (const wait of waits) {
        clock.advance(wait);
        await delay(50);
      }

      assert.equal(requests.length, 6, 'the save must be sent six times before it is given up on');
      assert.equal(statuses.at(-1), 'error', 'a save that was given up on must be reported as failed');
      assert.equal(errors.length, 1, 'the failure must be reported once');

      clock.advance(60_000);
      await delay(50);

      assert.equal(requests.length, 6, 'a save that was given up on must not be sent again');
    },
  );
});

test('a change made while a save is in flight survives a failed save', async () => {
  const gate = new SaveGate();

  await withAutosave(
    async () => {
      await gate.wait();
      return refusingServer();
    },
    async ({ requests, clock, drawShape }) => {
      drawShape('shape:first');
      await delay(50);
      clock.advance(0);
      await delay(50);

      assert.equal(requests.length, 1, 'the first save must be sent');

      drawShape('shape:second');
      await delay(50);

      gate.release();
      await delay(50);

      assert.equal(requests.length, 1, 'a failed save must not be sent again straight away');

      clock.advance(SAVE_RETRY_BASE_DELAY_MS);
      await delay(50);

      assert.equal(requests.length, 2, 'the failed save must be sent again');
      assert.ok(
        requests[1]!.body.document.records['shape:second'],
        'the change made while the save was in flight must not be lost',
      );
    },
  );
});

test('the board is only reported as saved once the server holds the work', async () => {
  const gate = new SaveGate();

  await withAutosave(
    async (request) => {
      if (request.body.document.records['shape:second']) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      await gate.wait();
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    async ({ requests, clock, drawShape, statuses }) => {
      drawShape('shape:first');
      await delay(50);
      clock.advance(0);
      await delay(50);

      assert.equal(requests.length, 1);
      assert.equal(statuses.at(-1), 'saving');

      drawShape('shape:second');
      await delay(50);

      gate.release();
      await delay(50);

      const sinceSaving = statuses.slice(statuses.indexOf('saving'));
      assert.ok(
        !sinceSaving.includes('saved'),
        'the board must not read as saved while a change is not on the server',
      );
      assert.equal(statuses.at(-1), 'unsaved');

      clock.advance(0);
      await delay(50);

      assert.equal(requests.length, 2, 'the change made during the save must be saved again');
      assert.equal(statuses.at(-1), 'saved', 'the board must read as saved once the server holds it');
    },
  );
});

test('leaving the board flushes the work that has not reached the server', async () => {
  await withAutosave(
    () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    async ({ requests, drawShape, autosave }) => {
      drawShape('shape:first');
      await delay(50);

      assert.equal(requests.length, 0, 'the save waits for the debounce');

      await autosave.flush();
      await delay(50);

      assert.equal(requests.length, 1, 'leaving the board must flush the outstanding work');
      assert.ok(
        requests[0]!.body.document.records['shape:first'],
        'the flush must carry the work the author left behind',
      );
    },
  );
});

test('hiding the page flushes the work that has not reached the server', async () => {
  await withAutosave(
    () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    async ({ requests, page, drawShape }) => {
      drawShape('shape:first');
      await delay(50);

      page.hide();
      await delay(50);

      assert.equal(requests.length, 1, 'hiding the page must flush the outstanding work');
      assert.ok(
        requests[0]!.body.document.records['shape:first'],
        'the flush must carry the whole document',
      );
    },
  );
});

test('closing the page sends the work that has not reached the server', async () => {
  await withAutosave(
    () => new Response(JSON.stringify({ success: true }), { status: 200 }),
    async ({ requests, page, drawShape }) => {
      drawShape('shape:first');
      await delay(50);

      page.close();
      await delay(50);

      assert.equal(requests.length, 1, 'closing the page must send the outstanding work');
      assert.ok(
        requests[0]!.keepalive,
        'the request must be one the browser keeps alive past the page',
      );
      assert.ok(
        requests[0]!.body.document.records['shape:first'],
        'the request must carry the work the author left behind',
      );
    },
  );
});

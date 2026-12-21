import test from 'node:test';
import assert from 'node:assert/strict';
import { BoardPreviewUploader, PREVIEW_UPLOAD_INTERVAL_MS } from '../preview.js';
import { createTestCanvas } from '../../test-support/canvas.js';
import { FakeSessionStorage } from '../../test-support/session-storage.js';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface CapturedRequest {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

/**
 * A clock the test drives by hand, so a throttle can be exercised without
 * waiting for it.
 */
class FakeClock {
  private current = 0;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();
  private nextId = 1;

  now = (): number => this.current;

  schedule = (callback: () => void, delayMs: number): (() => void) => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.current + delayMs, callback });
    return () => {
      this.timers.delete(id);
    };
  };

  advance(ms: number): void {
    this.current += ms;
    const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= this.current);
    for (const [id, timer] of due) {
      this.timers.delete(id);
      timer.callback();
    }
  }
}

/**
 * Runs a preview uploader against a captured request log.
 */
async function withPreviewUploader(
  run: (context: {
    requests: CapturedRequest[];
    clock: FakeClock;
    drawShape: (id: string) => void;
    uploader: BoardPreviewUploader;
  }) => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  const requests: CapturedRequest[] = [];

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body: JSON.parse(String(init?.body)),
      });
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const clock = new FakeClock();
    const { controller, drawShape } = createTestCanvas();
    const uploader = new BoardPreviewUploader({
      boardId: 'board-1',
      getController: () => controller,
      now: clock.now,
      schedule: clock.schedule,
    });

    await run({ requests, clock, drawShape, uploader });
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
}

test('the board preview is uploaded at most once every fifteen seconds', async () => {
  await withPreviewUploader(async ({ requests, clock, drawShape, uploader }) => {
    uploader.start();

    drawShape('shape:first');
    await delay(80);
    assert.equal(requests.length, 1, 'the first change must upload the preview');

    drawShape('shape:second');
    await delay(80);
    assert.equal(
      requests.length,
      1,
      'a change inside the window must not upload the preview again',
    );

    clock.advance(PREVIEW_UPLOAD_INTERVAL_MS);
    await delay(50);
    assert.equal(
      requests.length,
      2,
      'the pending preview must be uploaded once the window has passed',
    );

    drawShape('shape:third');
    await delay(80);
    assert.equal(requests.length, 2, 'a change must not upload the preview again straight away');

    clock.advance(PREVIEW_UPLOAD_INTERVAL_MS - 1);
    await delay(50);
    assert.equal(
      requests.length,
      2,
      'the preview must not be uploaded before the window has passed',
    );

    clock.advance(1);
    await delay(50);
    assert.equal(requests.length, 3, 'the preview must be uploaded once the window has passed');

    uploader.stop();
  });
});

test('the board preview is uploaded once more when the board is closed', async () => {
  await withPreviewUploader(async ({ requests, drawShape, uploader }) => {
    uploader.start();

    drawShape('shape:first');
    await delay(80);
    assert.equal(requests.length, 1);

    drawShape('shape:second');
    await delay(80);
    assert.equal(requests.length, 1, 'the preview is still inside its window');

    uploader.stop();
    await uploader.flush();
    await delay(50);

    assert.equal(requests.length, 2, 'closing the board must upload the pending preview');
    assert.equal(requests[1]!.url, '/api/boards/board-1/thumbnail');
  });
});

test('a preview upload carries the preview alone', async () => {
  await withPreviewUploader(async ({ requests, drawShape, uploader }) => {
    uploader.start();

    drawShape('shape:first');
    await delay(80);

    assert.equal(requests.length, 1);
    assert.equal(requests[0]!.method, 'PATCH');
    assert.deepEqual(
      Object.keys(requests[0]!.body),
      ['thumbnail'],
      'a preview upload must carry the preview and nothing else',
    );

    const thumbnail = requests[0]!.body.thumbnail;
    assert.equal(typeof thumbnail, 'string');
    assert.ok((thumbnail as string).startsWith('<svg'), 'the preview must be uploaded as raw SVG');
    assert.ok(
      !(thumbnail as string).startsWith('data:'),
      'the preview must not be uploaded as a data URL',
    );

    uploader.stop();
  });
});

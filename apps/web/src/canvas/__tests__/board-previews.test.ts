import test from 'node:test';
import assert from 'node:assert/strict';
import { BoardThumbnailCache } from '../../api/boardThumbnailCache.js';
import { fetchBoardThumbnail } from '../../api/boards.js';
import {
  BoardThumbnailViewport,
  type ThumbnailEntry,
  type ThumbnailObserver,
} from '../../hooks/useBoardThumbnail.js';

const PREVIEW = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" /></svg>';

/**
 * An observer the test drives by hand, so the cards on screen are chosen by
 * the test rather than by a viewport.
 */
class FakeObserver implements ThumbnailObserver {
  constructor(private readonly callback: (entries: ThumbnailEntry[]) => void) {}

  observe(): void {}

  unobserve(): void {}

  disconnect(): void {}

  reveal(target: Element): void {
    this.callback([{ target, isIntersecting: true }]);
  }
}

/**
 * A card element, seen by the observer as nothing more than a target.
 */
function cardElement(): Element {
  return { nodeName: 'DIV' } as unknown as Element;
}

/**
 * Answers a request with the given preview.
 */
function stubFetch(preview: string | null, requests: string[]): () => void {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    requests.push(String(input));
    return new Response(JSON.stringify({ success: true, data: { thumbnail: preview } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  return () => {
    globalThis.fetch = originalFetch;
  };
}

test('a card fetches the preview of its board on its own', async () => {
  const requests: string[] = [];
  const restore = stubFetch(PREVIEW, requests);

  try {
    const preview = await fetchBoardThumbnail('board-1');

    assert.equal(preview, PREVIEW);
    assert.deepEqual(
      requests,
      ['/api/boards/board-1/thumbnail'],
      'the preview must be fetched from the board it belongs to',
    );
  } finally {
    restore();
  }
});

test('a board without a preview answers with nothing', async () => {
  const originalFetch = globalThis.fetch;

  globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify({ success: true, data: { thumbnail: null } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  try {
    assert.equal(await fetchBoardThumbnail('board-1'), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a preview already fetched is reused rather than fetched a second time', async () => {
  let calls = 0;
  const cache = new BoardThumbnailCache(async () => {
    calls += 1;
    return PREVIEW;
  });

  assert.equal(cache.peek('board-1'), undefined, 'no preview is fetched before it is asked for');

  const first = await cache.load('board-1');
  const second = await cache.load('board-1');

  assert.equal(first, PREVIEW);
  assert.equal(second, PREVIEW);
  assert.equal(calls, 1, 'the preview of a board must be fetched once');
  assert.equal(cache.peek('board-1'), PREVIEW);
});

test('a board with no preview is known to have none', async () => {
  const cache = new BoardThumbnailCache(async () => null);

  assert.equal(await cache.load('board-1'), null);
  assert.equal(cache.peek('board-1'), null, 'the absence of a preview is remembered');
});

test('a refreshed preview is fetched again, and the previews of other boards are left alone', async () => {
  const fetched: string[] = [];
  const cache = new BoardThumbnailCache(async (boardId) => {
    fetched.push(boardId);
    return PREVIEW;
  });

  await cache.load('board-1');
  await cache.load('board-2');
  assert.deepEqual(fetched, ['board-1', 'board-2']);

  cache.invalidate('board-1');

  assert.equal(cache.peek('board-1'), undefined, 'the stale preview must be forgotten');
  assert.equal(cache.peek('board-2'), PREVIEW, 'the preview of another board must be kept');

  await cache.load('board-1');
  assert.deepEqual(
    fetched,
    ['board-1', 'board-2', 'board-1'],
    'a preview that changed must be fetched again, and only for that board',
  );
});

test('the dashboard transfers the previews of the cards that need them only', async () => {
  const requests: string[] = [];
  const restore = stubFetch(PREVIEW, requests);

  try {
    const cache = new BoardThumbnailCache(fetchBoardThumbnail);
    const observers: FakeObserver[] = [];
    const viewport = new BoardThumbnailViewport(cache, (callback) => {
      const observer = new FakeObserver(callback);
      observers.push(observer);
      return observer;
    });

    const boardIds = ['board-1', 'board-2', 'board-3', 'board-4', 'board-5'];
    const elements = boardIds.map(() => cardElement());

    for (const [index, element] of elements.entries()) {
      viewport.demand(boardIds[index]!, element);
    }

    assert.deepEqual(requests, [], 'a card that is off screen must not fetch its preview');

    observers[0]!.reveal(elements[0]!);
    observers[0]!.reveal(elements[3]!);
    await Promise.resolve();

    assert.deepEqual(
      requests,
      ['/api/boards/board-1/thumbnail', '/api/boards/board-4/thumbnail'],
      'only the cards on screen may fetch their preview',
    );

    // A card that comes back into view asks for the preview it already holds.
    observers[0]!.reveal(elements[0]!);
    await Promise.resolve();

    assert.equal(requests.length, 2, 'a preview already fetched must not be fetched again');
  } finally {
    restore();
  }
});

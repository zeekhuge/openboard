import test from 'node:test';
import assert from 'node:assert/strict';
import { CLIENT_ID_HEADER } from '@openboard/shared';
import { openLiveSync } from '../useBoardLiveSync.js';
import { BoardAutosave } from '../autosave.js';
import { getClientId } from '../../api/client.js';
import type { BoardCanvasController } from '../controller.js';
import type { BoardDocument, BoardMetadataUpdate } from '@openboard/shared';
import { createTestCanvas, createRectangle } from '../../test-support/canvas.js';
import { FakeSessionStorage } from '../../test-support/session-storage.js';

class FakeEventSource {
  static instances: FakeEventSource[] = [];

  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;

  constructor(public readonly url: string) {
    FakeEventSource.instances.push(this);
  }

  close(): void {
    this.closed = true;
  }

  emit(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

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

/**
 * The board as the server holds it: the last document it was given.
 */
class StoredBoard {
  document!: BoardDocument | null;
}

test('live-sync client reads the canvas from the document frame and the metadata from the metadata frame', () => {
  const originalEventSource = globalThis.EventSource;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;

  try {
    const mergedDocuments: BoardDocument[] = [];
    const controller = {
      mergeRemoteDocument: (doc: BoardDocument) => {
        mergedDocuments.push(doc);
      },
    } as unknown as BoardCanvasController;

    const metadataUpdates: BoardMetadataUpdate[] = [];
    const canvasUpdates: BoardDocument[] = [];

    const connection = openLiveSync({
      boardId: 'board-1',
      getController: () => controller,
      onBoardMetadataUpdated: (metadata) => metadataUpdates.push(metadata),
      onRemoteCanvasUpdated: (doc) => canvasUpdates.push(doc),
    });

    assert.ok(connection);
    const source = FakeEventSource.instances[FakeEventSource.instances.length - 1]!;
    assert.equal(source.url, '/api/boards/board-1/live');

    // A document frame carries the canvas document
    const document: BoardDocument = {
      schemaVersion: 1,
      records: { 'shape:remote_box': { id: 'shape:remote_box', typeName: 'shape' } },
    };
    source.emit({ type: 'canvas_updated', boardId: 'board-1', document });

    assert.equal(mergedDocuments.length, 1);
    assert.deepEqual(mergedDocuments[0], document);
    assert.equal(canvasUpdates.length, 1);
    assert.deepEqual(canvasUpdates[0], document);
    assert.equal(metadataUpdates.length, 0);

    // A metadata frame carries board metadata only
    source.emit({
      type: 'board_updated',
      boardId: 'board-1',
      metadata: {
        name: 'Renamed Board',
        description: 'From a metadata frame',
        favorite: true,
        updatedAt: '2026-01-01T00:00:00.000Z',
        revision: 4,
      },
    });

    assert.equal(metadataUpdates.length, 1);
    assert.equal(metadataUpdates[0]?.name, 'Renamed Board');
    assert.equal(metadataUpdates[0]?.description, 'From a metadata frame');
    assert.equal(metadataUpdates[0]?.favorite, true);
    assert.equal(metadataUpdates[0]?.updatedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(
      metadataUpdates[0]?.revision,
      4,
      'the revision the board is held at must reach the listener',
    );
    assert.equal(mergedDocuments.length, 1, 'a metadata frame must not merge a canvas document');
    assert.equal(canvasUpdates.length, 1);

    // A metadata frame that still carries a document must not be applied to the canvas
    source.emit({
      type: 'board_updated',
      boardId: 'board-1',
      metadata: {
        name: 'Renamed Board',
        favorite: true,
        updatedAt: '2026-01-01T00:00:00.000Z',
        revision: 4,
      },
      document,
    });

    assert.equal(mergedDocuments.length, 1, 'the canvas only follows the document frame');
    assert.equal(canvasUpdates.length, 1);
    assert.equal(metadataUpdates.length, 2);

    connection?.close();
    assert.equal(source.closed, true);
  } finally {
    globalThis.EventSource = originalEventSource;
  }
});

test('live-sync client keeps the metadata of a frame it authored but never its canvas', () => {
  const originalEventSource = globalThis.EventSource;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;

  try {
    const { store, controller, shapeIds } = createTestCanvas();
    const metadataUpdates: BoardMetadataUpdate[] = [];

    const connection = openLiveSync({
      boardId: 'board-1',
      getController: () => controller,
      clientId: 'session-a',
      onBoardMetadataUpdated: (metadata) => metadataUpdates.push(metadata),
    });

    const source = FakeEventSource.instances[FakeEventSource.instances.length - 1]!;

    source.emit({
      type: 'canvas_updated',
      boardId: 'board-1',
      document: {
        schemaVersion: 1,
        records: { 'shape:echoed': createRectangle('shape:echoed') },
      },
      authorId: 'session-a',
    });

    assert.deepEqual(shapeIds(), [], 'a frame this session authored must not touch the canvas');
    assert.equal(store.get('shape:echoed' as any), undefined);

    // The metadata of the same frame still applies, so names and favourites stay in step
    source.emit({
      type: 'board_updated',
      boardId: 'board-1',
      metadata: {
        name: 'Renamed Board',
        favorite: true,
        updatedAt: '2026-01-01T00:00:00.000Z',
        revision: 4,
      },
      authorId: 'session-a',
    });

    assert.equal(metadataUpdates.length, 1);
    assert.equal(metadataUpdates[0]?.name, 'Renamed Board');
    assert.equal(metadataUpdates[0]?.favorite, true);
    assert.deepEqual(shapeIds(), [], 'the metadata frame must not touch the canvas either');

    connection?.close();
  } finally {
    globalThis.EventSource = originalEventSource;
  }
});

test('live-sync client applies the canvas of a frame authored by someone else', async () => {
  const originalEventSource = globalThis.EventSource;
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;

    let saveCount = 0;
    globalThis.fetch = (async (_input: RequestInfo | URL, _init?: RequestInit) => {
      saveCount += 1;
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { controller, shapeIds } = createTestCanvas();

    const connection = openLiveSync({
      boardId: 'board-1',
      getController: () => controller,
      clientId: 'session-a',
    });

    const autosave = new BoardAutosave({
      boardId: 'board-1',
      getController: () => controller,
      debounceMs: 0,
    });
    autosave.start();

    const source = FakeEventSource.instances[FakeEventSource.instances.length - 1]!;

    // Another browser session
    source.emit({
      type: 'canvas_updated',
      boardId: 'board-1',
      document: {
        schemaVersion: 1,
        records: { 'shape:other_tab': createRectangle('shape:other_tab') },
      },
      authorId: 'session-b',
    });

    assert.deepEqual(shapeIds(), ['shape:other_tab']);

    // A change that came from outside a browser session, such as an AI agent
    source.emit({
      type: 'canvas_updated',
      boardId: 'board-1',
      document: {
        schemaVersion: 1,
        records: { 'shape:agent': createRectangle('shape:agent') },
      },
    });

    assert.deepEqual(shapeIds(), ['shape:agent']);

    // A remote frame is not a local edit, so it must not schedule a save
    await delay(80);
    assert.equal(saveCount, 0, 'a remote frame must not trigger a redundant save');

    autosave.stop();
    connection?.close();
  } finally {
    globalThis.EventSource = originalEventSource;
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

test('live-sync client - a save and the frame it produces leave the canvas unchanged', async () => {
  const originalEventSource = globalThis.EventSource;
  const originalFetch = globalThis.fetch;
  const originalSessionStorage = globalThis.sessionStorage;
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;

  try {
    globalThis.sessionStorage = new FakeSessionStorage() as unknown as Storage;
    const clientId = getClientId();

    const boardId = 'board-1';
    const { store, controller, drawShape, shapeIds } = createTestCanvas();

    // Stands in for the board on the server: it holds the last document it was given.
    const storedBoard = new StoredBoard();
    const firstSave = new SaveGate();
    let saveCount = 0;

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      saveCount += 1;
      const headers = new Headers(init?.headers);
      const body = JSON.parse(String(init?.body)) as { document: BoardDocument };
      storedBoard.document = body.document;

      if (saveCount === 1) {
        await firstSave.wait();
      }

      // The server broadcasts the frame for the save it just persisted, naming
      // the session that authored it.
      const source = FakeEventSource.instances[FakeEventSource.instances.length - 1];
      source?.emit({
        type: 'canvas_updated',
        boardId,
        document: body.document,
        authorId: headers.get(CLIENT_ID_HEADER) ?? undefined,
      });

      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const connection = openLiveSync({ boardId, getController: () => controller, clientId });

    const autosave = new BoardAutosave({
      boardId,
      getController: () => controller,
      debounceMs: 0,
    });
    autosave.start();

    drawShape('shape:first');
    await delay(80);
    assert.equal(saveCount, 1, 'the first shape must trigger a save');
    assert.ok(store.get('shape:first' as any));

    // The author draws another shape while the save is still in flight.
    drawShape('shape:second');
    await delay(80);

    const shapesBeforeEcho = shapeIds();

    // The echo of the save arrives late, carrying the snapshot taken before the
    // second shape was drawn.
    firstSave.release();
    await delay(80);

    assert.deepEqual(
      shapeIds(),
      shapesBeforeEcho,
      'the echoed frame must leave the canvas contents unchanged',
    );
    assert.ok(store.get('shape:second' as any), 'a shape drawn during the save must survive');

    // The change made during the save is saved by a second request.
    await delay(80);
    assert.equal(saveCount, 2, 'the change made during the save must be saved again');
    assert.ok(
      storedBoard.document?.records['shape:second'],
      'the board must end up holding the shape drawn during the save',
    );

    autosave.stop();
    connection?.close();
  } finally {
    globalThis.EventSource = originalEventSource;
    globalThis.fetch = originalFetch;
    globalThis.sessionStorage = originalSessionStorage;
  }
});

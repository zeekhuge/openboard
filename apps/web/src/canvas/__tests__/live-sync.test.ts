import test from 'node:test';
import assert from 'node:assert/strict';
import { openLiveSync } from '../useBoardLiveSync.js';
import type { BoardCanvasController } from '../controller.js';
import type { BoardDocument, BoardMetadataUpdate } from '@openboard/shared';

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
      },
    });

    assert.equal(metadataUpdates.length, 1);
    assert.equal(metadataUpdates[0]?.name, 'Renamed Board');
    assert.equal(metadataUpdates[0]?.description, 'From a metadata frame');
    assert.equal(metadataUpdates[0]?.favorite, true);
    assert.equal(metadataUpdates[0]?.updatedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(mergedDocuments.length, 1, 'a metadata frame must not merge a canvas document');
    assert.equal(canvasUpdates.length, 1);

    // A metadata frame that still carries a document must not be applied to the canvas
    source.emit({
      type: 'board_updated',
      boardId: 'board-1',
      metadata: { name: 'Renamed Board', favorite: true, updatedAt: '2026-01-01T00:00:00.000Z' },
      document,
    });

    assert.equal(mergedDocuments.length, 1, 'the canvas only follows the document frame');
    assert.equal(canvasUpdates.length, 1);
    assert.equal(metadataUpdates.length, 2);

    connection.close();
    assert.equal(source.closed, true);
  } finally {
    globalThis.EventSource = originalEventSource;
  }
});

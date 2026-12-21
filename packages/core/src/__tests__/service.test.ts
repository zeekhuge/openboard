import test from 'node:test';
import assert from 'node:assert/strict';
import { BoardService } from '../service.js';
import { BoardEventBus } from '../events.js';
import { MemoryBoardRepository, SQLiteBoardRepository } from '@openboard/storage';
import { BoardNotFoundError, BoardRevisionConflictError } from '@openboard/shared';
import type { BoardDocument, BoardMetadataUpdate } from '@openboard/shared';

test('BoardService with MemoryBoardRepository handles board domain operations and deep lifecycle', async () => {
  const repository = new MemoryBoardRepository();
  const service = new BoardService(repository);

  // 1. Create board with default values
  const board = await service.createBoard({ name: 'Architecture Design' });
  assert.ok(board.metadata.id);
  assert.equal(board.metadata.name, 'Architecture Design');
  assert.equal(board.metadata.favorite, false);
  assert.ok(board.document.records['document:document']);

  // 2. Retrieve board
  const fetched = await service.getBoard(board.metadata.id);
  assert.equal(fetched.metadata.name, 'Architecture Design');

  // 3. Toggle favorite
  const favorited = await service.toggleFavorite(board.metadata.id);
  assert.equal(favorited.metadata.favorite, true);

  // 4. Duplicate board
  const duplicate = await service.duplicateBoard(board.metadata.id, 'Architecture Design (Clone)');
  assert.notEqual(duplicate.metadata.id, board.metadata.id);
  assert.equal(duplicate.metadata.name, 'Architecture Design (Clone)');
  assert.equal(duplicate.metadata.favorite, false);

  // 5. List summaries
  const summaries = await service.listBoards();
  assert.equal(summaries.length, 2);

  // 6. Delete
  const deleted = await service.deleteBoard(board.metadata.id);
  assert.equal(deleted, true);

  // 7. Get non-existent throws BoardNotFoundError
  await assert.rejects(
    async () => {
      await service.getBoard(board.metadata.id);
    },
    (err: unknown) => err instanceof BoardNotFoundError,
  );

  // 8. Restore board
  const restored = await service.restoreBoard(board.metadata.id);
  assert.equal(restored, true);
  const afterRestore = await service.getBoard(board.metadata.id);
  assert.equal(afterRestore.metadata.id, board.metadata.id);

  // 9. Permanent delete
  const permDeleted = await service.permanentDeleteBoard(board.metadata.id);
  assert.equal(permDeleted, true);
  const trashAfterPerm = await service.listBoards({ deletedOnly: true });
  assert.equal(trashAfterPerm.length, 0);
});

test('BoardService live-update contract - lean metadata frame, document frame only on document change', async () => {
  const repository = new MemoryBoardRepository();
  const eventBus = new BoardEventBus();
  const service = new BoardService(repository, eventBus);

  const metadataFrames: BoardMetadataUpdate[] = [];
  const documentFrames: BoardDocument[] = [];

  eventBus.on('board:updated', (payload) => {
    metadataFrames.push(payload.metadata);
  });
  eventBus.on('canvas:updated', (payload) => {
    documentFrames.push(payload.document);
  });

  const board = await service.createBoard({
    name: 'Lean Frames',
    description: 'Metadata only',
  });
  const boardId = board.metadata.id;

  // A metadata-only change emits exactly one metadata frame and no document frame
  await service.updateBoard(boardId, { name: 'Renamed Board', favorite: true });

  assert.equal(metadataFrames.length, 1);
  assert.equal(documentFrames.length, 0);

  const metadataFrame = metadataFrames[0]!;
  assert.equal(metadataFrame.name, 'Renamed Board');
  assert.equal(metadataFrame.description, 'Metadata only');
  assert.equal(metadataFrame.favorite, true);
  assert.ok(metadataFrame.updatedAt);
  assert.equal(metadataFrame.revision, 0, 'a metadata-only change leaves the revision alone');
  assert.deepEqual(Object.keys(metadataFrame).sort(), [
    'description',
    'favorite',
    'name',
    'revision',
    'updatedAt',
  ]);

  // The rendered preview never travels with a metadata frame
  const preview = `data:image/svg+xml;utf8,${'<svg>'.repeat(512)}`;
  await service.updateBoard(boardId, { thumbnail: preview });

  assert.equal(metadataFrames.length, 2);
  assert.equal(documentFrames.length, 0);
  assert.ok(
    !JSON.stringify(metadataFrames[1]).includes('svg'),
    'metadata frame must not carry the board preview',
  );

  // A canvas document change emits a document frame carrying the new document
  const largeDocument: BoardDocument = {
    schemaVersion: 1,
    records: {
      'document:document': {
        typeName: 'document',
        id: 'document:document',
        name: '',
        meta: {},
        gridSize: 10,
      },
      'page:page': { typeName: 'page', id: 'page:page', name: 'Page 1', index: 'a1', meta: {} },
      ...Object.fromEntries(
        Array.from({ length: 300 }, (_unused, index) => [
          `shape:shape_${index}`,
          {
            typeName: 'shape',
            id: `shape:shape_${index}`,
            type: 'geo',
            x: index,
            y: index,
            props: { geo: 'rectangle', fill: 'solid' },
          },
        ]),
      ),
    },
  };

  await service.updateBoard(boardId, { document: largeDocument });

  assert.equal(metadataFrames.length, 3);
  assert.equal(documentFrames.length, 1);
  assert.equal(documentFrames[0], largeDocument);

  // Re-saving an unchanged document emits a metadata frame but no further document frame
  await service.updateBoard(boardId, { document: largeDocument });

  assert.equal(metadataFrames.length, 4);
  assert.equal(documentFrames.length, 1);

  // A metadata frame stays a few hundred bytes whatever the board weighs
  const frameBytes = JSON.stringify(metadataFrames[3]).length;
  assert.ok(frameBytes < 512, `metadata frame must stay small, got ${frameBytes} bytes`);
});

test('BoardService live-update contract - frames name the session that authored the change', async () => {
  const repository = new MemoryBoardRepository();
  const eventBus = new BoardEventBus();
  const service = new BoardService(repository, eventBus);

  const metadataAuthors: Array<string | undefined> = [];
  const documentAuthors: Array<string | undefined> = [];

  eventBus.on('board:updated', (payload) => {
    metadataAuthors.push(payload.authorId);
  });
  eventBus.on('canvas:updated', (payload) => {
    documentAuthors.push(payload.authorId);
  });

  const board = await service.createBoard({ name: 'Authorship' });
  const boardId = board.metadata.id;

  // A change made by a browser session names that session on both frames
  await service.updateBoard(boardId, { name: 'Renamed Board' }, { authorId: 'tab-1' });

  assert.equal(metadataAuthors.length, 1);
  assert.equal(metadataAuthors[0], 'tab-1');
  assert.equal(documentAuthors.length, 0);

  const document: BoardDocument = {
    schemaVersion: 1,
    records: {
      ...board.document.records,
      'shape:box': {
        typeName: 'shape',
        id: 'shape:box',
        type: 'geo',
        x: 0,
        y: 0,
        props: { geo: 'rectangle', fill: 'solid' },
      },
    },
  };

  await service.updateBoard(boardId, { document }, { authorId: 'tab-1' });

  assert.equal(metadataAuthors.length, 2);
  assert.equal(metadataAuthors[1], 'tab-1');
  assert.equal(documentAuthors.length, 1);
  assert.equal(documentAuthors[0], 'tab-1');

  // A change made outside a browser session, such as by an AI agent, names nobody
  await service.updateBoard(boardId, { name: 'Renamed Again' });

  assert.equal(metadataAuthors.length, 3);
  assert.equal(metadataAuthors[2], undefined);
  assert.equal(documentAuthors.length, 1);
});

test('BoardService document revisions - the canvas document carries a revision that rises with it', async () => {
  const repository = new MemoryBoardRepository();
  const service = new BoardService(repository);

  const board = await service.createBoard({ name: 'Revisions' });
  const boardId = board.metadata.id;
  assert.equal(board.metadata.revision, 0, 'a new board starts at revision 0');

  const document: BoardDocument = {
    schemaVersion: 1,
    records: {
      'shape:box': { typeName: 'shape', id: 'shape:box', type: 'geo', x: 0, y: 0, props: {} },
    },
  };

  // A write that declares the current revision is applied, and the revision rises
  const applied = await service.updateBoard(boardId, { document, revision: 0 });
  assert.equal(applied.metadata.revision, 1);
  assert.ok(applied.document.records['shape:box']);

  // A metadata-only change leaves the revision alone, even on a stale revision
  const renamed = await service.updateBoard(boardId, { name: 'Renamed', revision: 0 });
  assert.equal(renamed.metadata.name, 'Renamed');
  assert.equal(renamed.metadata.revision, 1);

  const favorited = await service.toggleFavorite(boardId);
  assert.equal(favorited.metadata.favorite, true);
  assert.equal(favorited.metadata.revision, 1);

  // A write that declares no revision is applied as it is
  const secondDocument: BoardDocument = {
    schemaVersion: 1,
    records: {
      ...document.records,
      'shape:other': { typeName: 'shape', id: 'shape:other', type: 'geo', x: 5, y: 5, props: {} },
    },
  };
  const withoutRevision = await service.updateBoard(boardId, { document: secondDocument });
  assert.equal(withoutRevision.metadata.revision, 2);
  assert.ok(withoutRevision.document.records['shape:other']);

  // A write that declares a revision the board no longer holds is refused
  await assert.rejects(
    async () => {
      await service.updateBoard(boardId, { document, revision: 0 });
    },
    (err: unknown) =>
      err instanceof BoardRevisionConflictError && err.board.metadata.revision === 2,
  );

  // The board still holds the newer document
  const stored = await service.getBoard(boardId);
  assert.equal(stored.metadata.revision, 2);
  assert.ok(stored.document.records['shape:other']);
});

test('BoardService board previews - refreshing a preview leaves the canvas document and the revision alone', async () => {
  const repository = new MemoryBoardRepository();
  const eventBus = new BoardEventBus();
  const service = new BoardService(repository, eventBus);

  const metadataFrames: BoardMetadataUpdate[] = [];
  const documentFrames: BoardDocument[] = [];

  eventBus.on('board:updated', (payload) => {
    metadataFrames.push(payload.metadata);
  });
  eventBus.on('canvas:updated', (payload) => {
    documentFrames.push(payload.document);
  });

  const board = await service.createBoard({ name: 'Previews' });
  const boardId = board.metadata.id;

  const document: BoardDocument = {
    schemaVersion: 1,
    records: {
      'shape:box': { typeName: 'shape', id: 'shape:box', type: 'geo', x: 0, y: 0, props: {} },
    },
  };

  const saved = await service.updateBoard(boardId, { document });
  assert.equal(saved.metadata.revision, 1);

  const metadataFramesBeforePreview = metadataFrames.length;
  const documentFramesBeforePreview = documentFrames.length;

  const preview = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" /></svg>';
  const refreshed = await service.updateBoardThumbnail(boardId, preview);

  assert.equal(refreshed.metadata.thumbnail, preview, 'the preview must be stored');
  assert.equal(refreshed.metadata.revision, 1, 'a preview must leave the revision alone');
  assert.deepEqual(
    refreshed.document,
    saved.document,
    'a preview must leave the canvas document alone',
  );
  assert.equal(
    refreshed.metadata.updatedAt,
    saved.metadata.updatedAt,
    'a preview must leave the board timestamp alone',
  );

  assert.equal(
    metadataFrames.length - metadataFramesBeforePreview,
    1,
    'a preview refresh emits one metadata frame',
  );
  assert.equal(
    documentFrames.length - documentFramesBeforePreview,
    0,
    'a preview refresh emits no document frame',
  );
  assert.ok(
    !JSON.stringify(metadataFrames[metadataFrames.length - 1]).includes('svg'),
    'the metadata frame must not carry the preview',
  );

  // The board on disk holds the canvas document it held before
  const stored = await service.getBoard(boardId);
  assert.equal(stored.metadata.thumbnail, preview);
  assert.equal(stored.metadata.revision, 1);
  assert.deepEqual(stored.document, saved.document);

  // A write that carries the preview and nothing else is a preview refresh too
  const viaUpdate = await service.updateBoard(boardId, { thumbnail: '<svg></svg>' });
  assert.equal(viaUpdate.metadata.thumbnail, '<svg></svg>');
  assert.equal(viaUpdate.metadata.revision, 1);
  assert.deepEqual(viaUpdate.document, saved.document);
});

test('BoardService with SQLiteBoardRepository (:memory:) behaves identically', async () => {
  const repository = new SQLiteBoardRepository({ dbPath: ':memory:' });
  const service = new BoardService(repository);

  // 1. Create board
  const board = await service.createBoard({
    name: 'SQLite Backed Board',
    description: 'Testing service with SQLite',
  });
  assert.ok(board.metadata.id);
  assert.equal(board.metadata.name, 'SQLite Backed Board');
  assert.equal(board.metadata.description, 'Testing service with SQLite');

  // 2. Retrieve board
  const fetched = await service.getBoard(board.metadata.id);
  assert.equal(fetched.metadata.name, 'SQLite Backed Board');
  assert.equal(fetched.metadata.description, 'Testing service with SQLite');

  // 3. Toggle favorite
  const favorited = await service.toggleFavorite(board.metadata.id);
  assert.equal(favorited.metadata.favorite, true);

  // 4. Duplicate board
  const duplicate = await service.duplicateBoard(board.metadata.id);
  assert.equal(duplicate.metadata.name, 'SQLite Backed Board (Copy)');

  // 5. List summaries
  const summaries = await service.listBoards();
  assert.equal(summaries.length, 2);

  // 6. Delete
  const deleted = await service.deleteBoard(board.metadata.id);
  assert.equal(deleted, true);

  // 7. Get non-existent throws BoardNotFoundError
  await assert.rejects(
    async () => {
      await service.getBoard(board.metadata.id);
    },
    (err: unknown) => err instanceof BoardNotFoundError,
  );

  // 8. Restore board
  const restored = await service.restoreBoard(board.metadata.id);
  assert.equal(restored, true);
  const afterRestore = await service.getBoard(board.metadata.id);
  assert.equal(afterRestore.metadata.id, board.metadata.id);

  // 9. Permanent delete
  const permDeleted = await service.permanentDeleteBoard(board.metadata.id);
  assert.equal(permDeleted, true);
  const trashAfterPerm = await service.listBoards({ deletedOnly: true });
  assert.equal(trashAfterPerm.length, 0);

  repository.close();
});

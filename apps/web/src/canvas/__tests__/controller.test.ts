import test from 'node:test';
import assert from 'node:assert/strict';

// Polyfill RAF in Node environment for tldraw store reactive listener testing
if (typeof globalThis.requestAnimationFrame === 'undefined') {
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(cb, 16) as any;
  globalThis.cancelAnimationFrame = (id: number) => clearTimeout(id);
}

import { createTLStore } from 'tldraw';
import { BoardCanvasController } from '../controller.js';
import { createRectangle, createTestCanvas } from '../../test-support/canvas.js';

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test('BoardCanvasController - subscribes strictly to user-generated document changes', async () => {
  const store = createTLStore();
  store.loadStoreSnapshot({
    store: {
      'document:document': {
        typeName: 'document',
        id: 'document:document',
        name: '',
        meta: {},
        gridSize: 10,
      },
      'page:page': { typeName: 'page', id: 'page:page', name: 'Page 1', index: 'a1', meta: {} },
    } as any,
    schema: store.schema.serialize(),
  });

  // Mock Editor holding this store
  const mockEditor: any = {
    store,
    getCurrentPageShapes: () => [],
    getSelectedShapes: () => [],
    getViewportPageBounds: () => ({ x: 0, y: 0, w: 1920, h: 1080 }),
  };

  const controller = new BoardCanvasController(mockEditor);
  assert.equal(controller.isDisposed(), false);

  let changeCount = 0;
  const unsubscribe = controller.subscribeToDocumentChanges(() => {
    changeCount++;
  });

  // 1. Session/Pointer change should NOT trigger document change listener
  store.update('pointer:pointer' as any, (p: any) => ({ ...p, x: 100, y: 100 }));

  // Wait for RAF tick
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(
    changeCount,
    0,
    'Pointer/session mutations must not trigger document autosave listener',
  );

  // 2. Document change (adding a page) SHOULD trigger listener
  store.put([
    {
      id: 'page:page_2' as any,
      typeName: 'page',
      name: 'Page 2',
      index: 'a2' as any,
      meta: {},
    },
  ]);

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(changeCount, 1, 'Document-scoped additions must trigger listener');

  // 3. Extract serialized document
  const doc = controller.getDocument();
  assert.ok(doc.records['page:page_2']);

  // 4. Remote change should NOT trigger listener
  store.mergeRemoteChanges(() => {
    store.put([
      {
        id: 'page:page_3' as any,
        typeName: 'page',
        name: 'Page 3',
        index: 'a3' as any,
        meta: {},
      },
    ]);
  });

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(changeCount, 1, 'Remote changes must not trigger user autosave listener');

  // 5. mergeRemoteDocument merges external document changes without triggering user autosave
  controller.mergeRemoteDocument({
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
      'shape:remote_box': {
        id: 'shape:remote_box',
        typeName: 'shape',
        type: 'geo',
        x: 200,
        y: 200,
        rotation: 0,
        isLocked: false,
        opacity: 1,
        parentId: 'page:page',
        index: 'a1',
        props: {
          w: 100,
          h: 100,
          geo: 'rectangle',
          dash: 'draw',
          growY: 0,
          url: '',
          scale: 1,
          color: 'blue',
          labelColor: 'black',
          fill: 'none',
          size: 'm',
          font: 'draw',
          align: 'middle',
          verticalAlign: 'middle',
          richText: { type: 'doc', content: [{ type: 'paragraph' }] },
        },
        meta: {},
      },
    },
  });

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(changeCount, 1, 'mergeRemoteDocument must not trigger user autosave');
  assert.ok(store.get('shape:remote_box' as any), 'Remote shape must exist in active store');

  // 6. Unsubscribe and disposal
  unsubscribe();
  controller.dispose();
  assert.equal(controller.isDisposed(), true);
  assert.equal(controller.getEditor(), null);
});

test('a remote document that omits a shape the author changed leaves that shape alone', () => {
  const { store, controller, drawShape, updateShape, shapeIds } = createTestCanvas();

  drawShape('shape:mine');
  updateShape('shape:mine', { x: 500 });

  controller.mergeRemoteDocument({
    schemaVersion: 1,
    records: { 'shape:theirs': createRectangle('shape:theirs') },
  });

  assert.deepEqual(shapeIds(), ['shape:mine', 'shape:theirs']);
  assert.equal(
    (store.get('shape:mine' as any) as any).x,
    500,
    "the author's version of the shape must survive",
  );
});

test('a remote document that carries another version of a shape the author changed leaves the author version alone', () => {
  const { store, controller, drawShape, updateShape, shapeIds } = createTestCanvas();

  drawShape('shape:mine');
  updateShape('shape:mine', { x: 500 });

  controller.mergeRemoteDocument({
    schemaVersion: 1,
    records: { 'shape:mine': { ...createRectangle('shape:mine'), x: 900 } },
  });

  assert.deepEqual(shapeIds(), ['shape:mine']);
  assert.equal(
    (store.get('shape:mine' as any) as any).x,
    500,
    "the remote version must not overwrite the author's version",
  );
});

test('a remote document that contains a shape the author deleted leaves it deleted', () => {
  const { store, controller, removeShape, shapeIds } = createTestCanvas({
    shapes: ['shape:mine'],
  });

  removeShape('shape:mine');

  controller.mergeRemoteDocument({
    schemaVersion: 1,
    records: { 'shape:mine': createRectangle('shape:mine') },
  });

  assert.deepEqual(shapeIds(), [], 'a shape the author deleted must not come back');
  assert.equal(store.get('shape:mine' as any), undefined);
});

test('a shape an agent created appears next to the shape the author has not saved yet', () => {
  const { controller, drawShape, shapeIds } = createTestCanvas();

  drawShape('shape:mine');

  controller.mergeRemoteDocument({
    schemaVersion: 1,
    records: { 'shape:agent': createRectangle('shape:agent') },
  });

  assert.deepEqual(shapeIds(), ['shape:agent', 'shape:mine']);
});

test('a remote document that dropped a shape the author has not touched removes it', () => {
  const { controller, shapeIds } = createTestCanvas({ shapes: ['shape:stale'] });

  controller.mergeRemoteDocument({ schemaVersion: 1, records: {} });

  assert.deepEqual(shapeIds(), []);
});

test('a record changed before a save was captured stops counting as pending, a record changed after it keeps counting', () => {
  const { controller, drawShape, shapeIds } = createTestCanvas();

  drawShape('shape:saved');
  const capture = controller.captureDocument();

  drawShape('shape:unsaved');
  controller.acknowledgeSaved(capture.pendingToken);

  controller.mergeRemoteDocument({ schemaVersion: 1, records: {} });

  assert.deepEqual(
    shapeIds(),
    ['shape:unsaved'],
    'only the record changed after the capture may survive the remote document',
  );
});

test('applying a remote document does not mark the board as modified', async () => {
  const { controller, drawShape, updateShape } = createTestCanvas();

  let changeCount = 0;
  controller.subscribeToDocumentChanges(() => {
    changeCount += 1;
  });

  drawShape('shape:mine');
  updateShape('shape:mine', { x: 500 });
  await delay(40);
  assert.equal(changeCount, 1, 'the author edits must be reported as a change');

  controller.mergeRemoteDocument({
    schemaVersion: 1,
    records: { 'shape:agent': createRectangle('shape:agent') },
  });

  await delay(40);
  assert.equal(changeCount, 1, 'a remote document must not mark the board as modified');
});

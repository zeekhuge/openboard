import { createTLStore, type TLRecord, type TLStore } from 'tldraw';
import { BoardCanvasController } from '../canvas/controller.js';

// Polyfill RAF in Node environment for tldraw store reactive listener testing
if (typeof globalThis.requestAnimationFrame === 'undefined') {
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => setTimeout(cb, 16) as any;
  globalThis.cancelAnimationFrame = (id: number) => clearTimeout(id);
}

export interface TestCanvasOptions {
  /** Shapes the canvas starts with, as if the server had already stored them. */
  shapes?: string[];
}

export interface TestCanvas {
  store: TLStore;
  controller: BoardCanvasController;
  /** Adds a rectangle to the canvas the way a user draw would. */
  drawShape: (id: string) => void;
  /** Changes a rectangle on the canvas the way a user edit would. */
  updateShape: (id: string, patch: Record<string, unknown>) => void;
  /** Removes a rectangle from the canvas the way a user delete would. */
  removeShape: (id: string) => void;
  /** The ids of the shapes currently on the canvas. */
  shapeIds: () => string[];
}

/**
 * Builds a canvas backed by a real tldraw store, so a test can assert on the
 * canvas contents instead of on the calls made to apply a document.
 *
 * The shapes given as options are in place before the controller attaches, so
 * they count as stored work rather than as changes the author has to save.
 */
export function createTestCanvas(options: TestCanvasOptions = {}): TestCanvas {
  const store = createTLStore();

  const initialRecords: Record<string, unknown> = {
    'document:document': {
      typeName: 'document',
      id: 'document:document',
      name: '',
      meta: {},
      gridSize: 10,
    },
    'page:page': { typeName: 'page', id: 'page:page', name: 'Page 1', index: 'a1', meta: {} },
  };
  for (const id of options.shapes ?? []) {
    initialRecords[id] = createRectangle(id);
  }

  store.loadStoreSnapshot({
    store: initialRecords as any,
    schema: store.schema.serialize(),
  });

  const shapeIds = (): string[] =>
    Object.keys(store.getStoreSnapshot('document').store)
      .filter((id) => id.startsWith('shape:'))
      .sort();

  const mockEditor: any = {
    store,
    getCurrentPageShapes: () => shapeIds().map((id) => store.get(id as any)),
    getCurrentPageShapeIds: () => new Set(shapeIds()),
    getSelectedShapes: () => [],
    getViewportPageBounds: () => ({ x: 0, y: 0, w: 1920, h: 1080 }),
    getSvgString: async (ids: string[]) => ({
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">${ids
        .map((id) => `<rect id="${id}" width="100" height="100" />`)
        .join('')}</svg>`,
      width: 1920,
      height: 1080,
    }),
  };

  const controller = new BoardCanvasController(mockEditor);

  const drawShape = (id: string): void => {
    store.put([createRectangle(id) as unknown as TLRecord]);
  };

  const updateShape = (id: string, patch: Record<string, unknown>): void => {
    const current = store.get(id as any) as Record<string, unknown> | undefined;
    if (!current) {
      throw new Error(`Cannot update missing shape ${id}`);
    }
    store.put([{ ...current, ...patch } as unknown as TLRecord]);
  };

  const removeShape = (id: string): void => {
    store.remove([id as any]);
  };

  return { store, controller, drawShape, updateShape, removeShape, shapeIds };
}

/**
 * A complete geo shape record, as tldraw's schema expects it.
 */
export function createRectangle(id: string): Record<string, unknown> {
  return {
    id,
    typeName: 'shape',
    type: 'geo',
    x: 10,
    y: 10,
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
  };
}

import type { Editor, TLShape, Box, TLRecord, RecordsDiff } from 'tldraw';
import type { BoardDocument } from '@openboard/shared';
import { TldrawDocumentAdapter } from './adapter.js';

export type CanvasChangeCallback = () => void;

/** What the author did to a canvas record since their last successful save. */
export type PendingRecordKind = 'created' | 'updated' | 'deleted';

export interface PendingRecordChange {
  readonly kind: PendingRecordKind;
  /** The order of the change, used to tell it apart from the ones after it. */
  readonly seq: number;
}

/** A document taken for a save, together with the pending state that save covers. */
export interface DocumentCapture {
  readonly document: BoardDocument;
  readonly pendingToken: number;
}

/**
 * BoardCanvasController encapsulates live operations on an active tldraw Editor instance.
 *
 * Responsibilities:
 * - Decouples canvas document extraction and query operations from React components.
 * - Subscribes strictly to user-generated document changes ({ scope: 'document', source: 'user' }),
 *   filtering out ephemeral session state (camera pans, zooms, selection, cursor tracking).
 * - Tracks the records the author has changed or deleted since their last successful save,
 *   so a remote document leaves that work alone instead of overwriting it.
 * - Serves as the future bridge host for external AI agents (MCP live canvas control).
 */
export class BoardCanvasController {
  private editor: Editor | null = null;
  private disposed = false;
  private readonly listeners = new Set<CanvasChangeCallback>();
  private storeUnlisten: (() => void) | null = null;
  private readonly pendingRecords = new Map<string, PendingRecordChange>();
  private pendingSequence = 0;

  constructor(editor: Editor) {
    this.attachEditor(editor);
  }

  /**
   * Attaches an active tldraw Editor instance and sets up store listeners.
   */
  private attachEditor(editor: Editor): void {
    this.editor = editor;
    this.disposed = false;

    // Listen only to user-initiated document-scoped mutations
    this.storeUnlisten = editor.store.listen(
      (entry) => {
        if (this.disposed) return;
        this.recordPendingChanges(entry.changes);
        for (const listener of this.listeners) {
          try {
            listener();
          } catch (err) {
            console.error('[BoardCanvasController] Error in change listener:', err);
          }
        }
      },
      { scope: 'document', source: 'user' },
    );
  }

  /**
   * Records the author's own edits, so a remote document can leave them alone.
   */
  private recordPendingChanges(changes: RecordsDiff<TLRecord>): void {
    for (const id of Object.keys(changes.added)) {
      this.markPending(id, 'created');
    }
    for (const id of Object.keys(changes.updated)) {
      this.markPending(id, 'updated');
    }
    for (const id of Object.keys(changes.removed)) {
      this.markPending(id, 'deleted');
    }
  }

  private markPending(id: string, kind: PendingRecordKind): void {
    this.pendingSequence += 1;
    this.pendingRecords.set(id, { kind, seq: this.pendingSequence });
  }

  /**
   * The store hands its history to the listeners on the next animation frame.
   * Flushing it here keeps the pending records exact at the moment they are read.
   */
  private flushStoreHistory(): void {
    this.editor?.store._flushHistory();
  }

  /**
   * Gets the current live Editor instance, or null if disposed.
   */
  getEditor(): Editor | null {
    return this.disposed ? null : this.editor;
  }

  /**
   * Serializes the current active canvas state into an OpenBoard BoardDocument.
   */
  getDocument(): BoardDocument {
    if (!this.editor || this.disposed) {
      throw new Error(
        'Cannot get document: BoardCanvasController has no active editor or is disposed.',
      );
    }
    return TldrawDocumentAdapter.extractDocument(this.editor.store);
  }

  /**
   * Captures the canvas document for a save.
   *
   * The returned token stands for the pending state at the moment of the capture:
   * every change the author made before it is covered by the save, every change
   * made afterwards carries a higher sequence and stays pending.
   */
  captureDocument(): DocumentCapture {
    if (!this.editor || this.disposed) {
      throw new Error(
        'Cannot capture document: BoardCanvasController has no active editor or is disposed.',
      );
    }
    this.flushStoreHistory();
    return {
      document: TldrawDocumentAdapter.extractDocument(this.editor.store),
      pendingToken: this.pendingSequence,
    };
  }

  /**
   * Acknowledges a save that reached the server: the records it covered stop
   * counting as pending, the ones the author changed afterwards keep counting.
   */
  acknowledgeSaved(pendingToken: number): void {
    for (const [id, change] of this.pendingRecords) {
      if (change.seq <= pendingToken) {
        this.pendingRecords.delete(id);
      }
    }
  }

  /**
   * Subscribes to user-generated document changes.
   * Returns an unsubscribe function.
   */
  subscribeToDocumentChanges(callback: CanvasChangeCallback): () => void {
    if (this.disposed) {
      return () => {};
    }
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  /**
   * Returns all shapes on the currently active page.
   */
  getPageShapes(): TLShape[] {
    if (!this.editor || this.disposed) return [];
    return this.editor.getCurrentPageShapes();
  }

  /**
   * Returns all currently selected shapes.
   */
  getSelectedShapes(): TLShape[] {
    if (!this.editor || this.disposed) return [];
    return this.editor.getSelectedShapes();
  }

  /**
   * Returns the viewport page bounds (visible coordinate area).
   */
  getViewportBounds(): Box | null {
    if (!this.editor || this.disposed) return null;
    return this.editor.getViewportPageBounds();
  }

  /**
   * Renders the current board canvas as a raw SVG preview.
   *
   * The preview is stored as it comes out of here: a raw SVG is a third of the
   * size of the base64 data URL it replaces and needs no decoding on the way
   * to the dashboard.
   * Returns null if the board has no shapes or if rendering fails.
   */
  async generateThumbnailSvg(): Promise<string | null> {
    if (!this.editor || this.disposed) return null;
    try {
      const shapeIds = Array.from(this.editor.getCurrentPageShapeIds());
      if (shapeIds.length === 0) {
        return null;
      }
      const result = await this.editor.getSvgString(shapeIds, {
        scale: 0.5,
        background: true,
        padding: 16,
      });
      if (result && result.svg) {
        return result.svg;
      }
    } catch (err) {
      console.warn('[BoardCanvasController] Failed to generate SVG thumbnail:', err);
    }
    return null;
  }

  /**
   * Merges an updated remote BoardDocument into the active tldraw store.
   *
   * A record the author has changed or deleted since their last successful save
   * is left alone: their version wins over the remote one and a deleted record is
   * not brought back. Every other record takes the remote version. The merge runs
   * as a remote change, so it never marks the board as modified locally.
   */
  mergeRemoteDocument(doc: BoardDocument): void {
    if (!this.editor || this.disposed) return;

    this.flushStoreHistory();

    const normalizedRecords = TldrawDocumentAdapter.normalizeRecords(doc.records);
    const store = this.editor.store;

    store.mergeRemoteChanges(() => {
      // Identify records present in store but absent in new document (e.g. deleted shapes/bindings)
      const currentDocSnapshot = store.getStoreSnapshot('document').store;
      const idsToRemove: TLRecord['id'][] = [];
      for (const id of Object.keys(currentDocSnapshot)) {
        if (normalizedRecords[id]) continue;
        if (!id.startsWith('shape:') && !id.startsWith('binding:')) continue;
        if (this.pendingRecords.has(id)) continue;
        idsToRemove.push(id as TLRecord['id']);
      }

      if (idsToRemove.length > 0) {
        store.remove(idsToRemove);
      }

      // Put updated or created records, unless the author has a version of their own
      const recordsToPut: TLRecord[] = [];
      for (const [id, record] of Object.entries(normalizedRecords)) {
        if (this.pendingRecords.has(id)) continue;
        recordsToPut.push(record as unknown as TLRecord);
      }

      if (recordsToPut.length > 0) {
        store.put(recordsToPut);
      }
    });
  }

  /**
   * Whether the controller is disposed.
   */
  isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * Disposes the controller and cleans up store listeners.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.storeUnlisten) {
      this.storeUnlisten();
      this.storeUnlisten = null;
    }
    this.listeners.clear();
    this.pendingRecords.clear();
    this.editor = null;
  }
}

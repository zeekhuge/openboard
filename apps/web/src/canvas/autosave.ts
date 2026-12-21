import type { Board, BoardId } from '@openboard/shared';
import { saveBoardDocument, type BoardSavePayload } from '../api/boards.js';
import type { BoardCanvasController, DocumentCapture } from './controller.js';

export type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'error';

/**
 * How many times a save is sent before it is given up on.
 *
 * The first attempt is the save itself, every further attempt is a retry on
 * top of the board the server holds, so a storm of conflicting writes ends in
 * a reported failure instead of an endless loop.
 */
const MAX_SAVE_ATTEMPTS = 3;

export interface BoardAutosaveOptions {
  boardId: BoardId;
  getController: () => BoardCanvasController | null;
  /**
   * The revision the document the canvas was loaded with is held at.
   *
   * From then on the autosave keeps the revision itself: it moves forward
   * when the server accepts a save or hands back a conflicting board.
   */
  revision?: number;
  debounceMs?: number;
  onStatusChange?: (status: SaveStatus) => void;
  onSaveSuccess?: () => void;
  onSaveError?: (error: Error) => void;
}

/**
 * Reads the board the server holds out of a revision conflict response.
 */
function readConflictingBoard(body: unknown): Board | null {
  const board = (body as { error?: { details?: { board?: Board } } })?.error?.details?.board;
  if (!board || typeof board.metadata?.revision !== 'number' || !board.document) {
    return null;
  }
  return board;
}

/**
 * BoardAutosave drives the debounced save cycle of a board canvas.
 *
 * It owns the timing and the in-flight bookkeeping, so the save behaviour can
 * be exercised without a React tree. Changes made while a save is in flight
 * schedule a second save, so nothing drawn in between is left behind.
 *
 * A save names the revision the server is believed to hold. When the server
 * holds a newer one it refuses the save and hands that board back, and the
 * autosave rebases onto it: the document the server holds is merged into the
 * canvas with the same rules as any other remote change, so the work the
 * author has not saved survives and the other writer's work is kept.
 *
 * A save carries the canvas document alone. The board preview is a rendering
 * of that canvas and travels on its own schedule, so a save stays as small as
 * the canvas it carries.
 */
export class BoardAutosave {
  private readonly boardId: BoardId;
  private readonly getController: () => BoardCanvasController | null;
  private readonly debounceMs: number;
  private readonly onStatusChange?: (status: SaveStatus) => void;
  private readonly onSaveSuccess?: () => void;
  private readonly onSaveError?: (error: Error) => void;

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private isSaving = false;
  private hasPendingChanges = false;
  private unsubscribe: (() => void) | null = null;

  /**
   * The revision the server is believed to hold for the document the canvas holds.
   *
   * It only moves when the server says so: a save it accepted, or a
   * conflicting board it handed back. A revision that arrives on a live-update
   * frame belongs to a document that may not be on the canvas yet, so it is
   * never declared: naming a stale revision earns a conflict and a rebase
   * instead of overwriting the other writer's work.
   */
  private revision: number | undefined;

  constructor(options: BoardAutosaveOptions) {
    this.boardId = options.boardId;
    this.getController = options.getController;
    this.debounceMs = options.debounceMs ?? 1000;
    this.onStatusChange = options.onStatusChange;
    this.onSaveSuccess = options.onSaveSuccess;
    this.onSaveError = options.onSaveError;
    this.revision = options.revision;
  }

  /**
   * Starts watching the canvas for user changes.
   */
  start(): void {
    const controller = this.getController();
    if (!controller) return;

    this.hasPendingChanges = false;
    this.setStatus('saved');

    this.unsubscribe = controller.subscribeToDocumentChanges(() => {
      this.hasPendingChanges = true;
      this.setStatus('unsaved');
      this.scheduleSave();
    });
  }

  /**
   * Stops watching the canvas and drops a scheduled save.
   */
  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  /**
   * Saves the current canvas immediately.
   */
  async saveNow(): Promise<boolean> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    const controller = this.getController();
    if (!controller) return true;

    try {
      const capture = controller.captureDocument();
      this.hasPendingChanges = false;
      return await this.saveDocument(controller, capture);
    } catch {
      return false;
    }
  }

  private scheduleSave(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.isSaving) return;

      const controller = this.getController();
      if (!controller) return;

      try {
        const capture = controller.captureDocument();
        this.hasPendingChanges = false;
        void this.saveDocument(controller, capture);
      } catch (err) {
        console.error('[BoardAutosave] Failed to extract document for saving:', err);
      }
    }, this.debounceMs);
  }

  private async saveDocument(
    controller: BoardCanvasController,
    capture: DocumentCapture,
  ): Promise<boolean> {
    this.isSaving = true;
    this.setStatus('saving');

    try {
      await this.sendSave(controller, capture);

      this.isSaving = false;

      // Changes made while the request was in flight are saved by a second request
      if (this.hasPendingChanges) {
        this.hasPendingChanges = false;
        this.setStatus('unsaved');
        this.scheduleSave();
      } else {
        this.setStatus('saved');
        this.onSaveSuccess?.();
      }

      return true;
    } catch (err) {
      this.isSaving = false;
      const error = err instanceof Error ? err : new Error(String(err));
      this.setStatus('error');
      this.onSaveError?.(error);
      return false;
    }
  }

  /**
   * Sends the captured document to the server.
   *
   * A conflict is not a failed save: the board the server holds is merged into
   * the canvas and the save is sent again on top of it, with the revision the
   * server holds.
   */
  private async sendSave(
    controller: BoardCanvasController,
    capture: DocumentCapture,
  ): Promise<void> {
    let current = capture;

    for (let attempt = 1; attempt <= MAX_SAVE_ATTEMPTS; attempt++) {
      const payload: BoardSavePayload = {
        document: current.document,
        revision: this.revision,
      };

      const response = await saveBoardDocument(this.boardId, payload);

      if (response.ok) {
        const body = await response.json().catch(() => null);
        this.adoptRevision(body?.data?.metadata?.revision);

        // The save covered the changes made before its capture, so those records
        // stop counting as pending. A record changed during the save keeps counting.
        controller.acknowledgeSaved(current.pendingToken);
        return;
      }

      const body = await response.json().catch(() => ({}));
      const conflict = readConflictingBoard(body);

      if (!conflict) {
        throw new Error(body?.error?.message || `Server returned status ${response.status}`);
      }

      if (attempt === MAX_SAVE_ATTEMPTS) {
        throw new Error(
          `The board changed on every attempt while saving, so the save was given up on.`,
        );
      }

      controller.mergeRemoteDocument(conflict.document);
      this.adoptRevision(conflict.metadata.revision);
      current = controller.captureDocument();
    }
  }

  /**
   * Takes the revision the server holds, never moving backwards.
   */
  private adoptRevision(revision: unknown): void {
    if (typeof revision !== 'number') return;
    if (this.revision === undefined || revision > this.revision) {
      this.revision = revision;
    }
  }

  private setStatus(status: SaveStatus): void {
    this.onStatusChange?.(status);
  }
}

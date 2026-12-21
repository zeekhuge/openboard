import type { BoardDocument, BoardId } from '@openboard/shared';
import { saveBoardDocument } from '../api/boards.js';
import type { BoardCanvasController, DocumentCapture } from './controller.js';

export type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'error';

export interface BoardAutosaveOptions {
  boardId: BoardId;
  getController: () => BoardCanvasController | null;
  debounceMs?: number;
  onStatusChange?: (status: SaveStatus) => void;
  onSaveSuccess?: () => void;
  onSaveError?: (error: Error) => void;
}

/**
 * BoardAutosave drives the debounced save cycle of a board canvas.
 *
 * It owns the timing and the in-flight bookkeeping, so the save behaviour can
 * be exercised without a React tree. Changes made while a save is in flight
 * schedule a second save, so nothing drawn in between is left behind.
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

  constructor(options: BoardAutosaveOptions) {
    this.boardId = options.boardId;
    this.getController = options.getController;
    this.debounceMs = options.debounceMs ?? 1000;
    this.onStatusChange = options.onStatusChange;
    this.onSaveSuccess = options.onSaveSuccess;
    this.onSaveError = options.onSaveError;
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
      const thumbnail: string | null = await controller.generateThumbnailSvg().catch(() => null);

      const payload: { document: BoardDocument; thumbnail?: string | null } = {
        document: capture.document,
        thumbnail,
      };

      const response = await saveBoardDocument(this.boardId, payload);

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body?.error?.message || `Server returned status ${response.status}`);
      }

      // The save covered the changes made before its capture, so those records
      // stop counting as pending. A record changed during the save keeps counting.
      controller.acknowledgeSaved(capture.pendingToken);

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

  private setStatus(status: SaveStatus): void {
    this.onStatusChange?.(status);
  }
}

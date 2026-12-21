import type { BoardId } from '@openboard/shared';
import { saveBoardThumbnail } from '../api/boards.js';
import { invalidateBoardThumbnail } from '../api/boardThumbnailCache.js';
import type { BoardCanvasController } from './controller.js';

/**
 * How often the board preview may be uploaded while a board is being edited.
 */
export const PREVIEW_UPLOAD_INTERVAL_MS = 15_000;

export interface BoardPreviewUploaderOptions {
  boardId: BoardId;
  getController: () => BoardCanvasController | null;
  intervalMs?: number;
  /** Reads the current time in milliseconds. */
  now?: () => number;
  /** Runs a callback after a delay and hands back the means to cancel it. */
  schedule?: (callback: () => void, delayMs: number) => () => void;
  onError?: (error: Error) => void;
}

/**
 * Runs a callback after a delay and hands back the means to cancel it.
 */
function scheduleWithTimeout(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
}

/**
 * BoardPreviewUploader keeps the stored preview of a board in step with the
 * canvas the author is editing.
 *
 * The preview is a rendering of the whole canvas, so uploading it with every
 * save made each save megabytes heavier than the canvas it carried. It is
 * uploaded on its own schedule instead: at most once every fifteen seconds
 * while the board is being edited, and once more when the board is closed.
 *
 * An upload touches the preview alone. The canvas document and its revision
 * are left as they are, so refreshing a preview can never take a board
 * backwards.
 */
export class BoardPreviewUploader {
  private readonly boardId: BoardId;
  private readonly getController: () => BoardCanvasController | null;
  private readonly intervalMs: number;
  private readonly now: () => number;
  private readonly schedule: (callback: () => void, delayMs: number) => () => void;
  private readonly onError?: (error: Error) => void;

  private unsubscribe: (() => void) | null = null;
  private cancelScheduled: (() => void) | null = null;
  private isUploading = false;

  /**
   * How many changes the canvas has seen, and how many of them the stored
   * preview already covers.
   */
  private changeCount = 0;
  private uploadedChangeCount = 0;

  /**
   * When the last preview was uploaded, used to hold the uploads apart.
   */
  private lastUploadAt: number | null = null;

  constructor(options: BoardPreviewUploaderOptions) {
    this.boardId = options.boardId;
    this.getController = options.getController;
    this.intervalMs = options.intervalMs ?? PREVIEW_UPLOAD_INTERVAL_MS;
    this.now = options.now ?? (() => Date.now());
    this.schedule = options.schedule ?? scheduleWithTimeout;
    this.onError = options.onError;
  }

  /**
   * Starts watching the canvas for changes worth a new preview.
   */
  start(): void {
    const controller = this.getController();
    if (!controller) return;

    this.unsubscribe = controller.subscribeToDocumentChanges(() => {
      this.changeCount += 1;
      this.pump();
    });
  }

  /**
   * Stops watching the canvas and drops a scheduled upload.
   */
  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.cancelScheduled?.();
    this.cancelScheduled = null;
  }

  /**
   * Uploads the current preview straight away, whatever the throttle allows.
   *
   * Called when the board is closed: the preview the dashboard shows then
   * matches the canvas the author left behind.
   */
  async flush(): Promise<void> {
    this.cancelScheduled?.();
    this.cancelScheduled = null;
    await this.upload();
  }

  /**
   * Uploads the preview when the canvas has changed and the throttle allows it.
   */
  private pump(): void {
    if (this.isUploading) return;
    if (this.changeCount === this.uploadedChangeCount) return;

    if (this.lastUploadAt !== null) {
      const delay = Math.max(0, this.lastUploadAt + this.intervalMs - this.now());

      if (delay > 0) {
        if (!this.cancelScheduled) {
          this.cancelScheduled = this.schedule(() => {
            this.cancelScheduled = null;
            this.pump();
          }, delay);
        }
        return;
      }
    }

    void this.upload();
  }

  private async upload(): Promise<void> {
    if (this.isUploading) return;

    const controller = this.getController();
    if (!controller) return;

    this.isUploading = true;
    const capturedChangeCount = this.changeCount;
    let uploaded = false;

    try {
      const thumbnail = await controller.generateThumbnailSvg();
      const response = await saveBoardThumbnail(this.boardId, thumbnail);

      if (!response.ok) {
        throw new Error(`The board preview was refused with status ${response.status}.`);
      }

      this.uploadedChangeCount = capturedChangeCount;
      this.lastUploadAt = this.now();
      uploaded = true;

      // The dashboard holds the preview it fetched earlier; it must ask for
      // the preview the board holds now.
      invalidateBoardThumbnail(this.boardId);
    } catch (err) {
      this.onError?.(err instanceof Error ? err : new Error(String(err)));
    } finally {
      this.isUploading = false;
    }

    // A change made while the preview was on its way is still uncovered.
    if (uploaded) {
      this.pump();
    }
  }
}

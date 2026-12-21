import type { Board, BoardId } from '@openboard/shared';
import {
  saveBoardDocument,
  saveBoardDocumentOnUnload,
  type BoardSavePayload,
} from '../api/boards.js';
import type { BoardCanvasController, DocumentCapture } from './controller.js';

export type SaveStatus = 'saved' | 'saving' | 'unsaved' | 'error';

/**
 * How long the first retry of a failed save waits.
 */
export const SAVE_RETRY_BASE_DELAY_MS = 1_000;

/**
 * How much longer every further retry waits.
 */
export const SAVE_RETRY_BACKOFF_FACTOR = 2;

/**
 * The longest a retry waits, however many attempts came before it.
 */
export const SAVE_RETRY_MAX_DELAY_MS = 30_000;

/**
 * How many times a failed save is sent again before it is given up on.
 *
 * With the delays above a save is sent at most six times: once, and then after
 * 1, 2, 4, 8 and 16 seconds of waiting.
 */
export const MAX_SAVE_RETRIES = 5;

/**
 * How many times a save is sent before a conflict gives up on it.
 *
 * The first attempt is the save itself, every further attempt is a retry on
 * top of the board the server holds, so a storm of conflicting writes ends in
 * a reported failure instead of an endless loop.
 */
const MAX_CONFLICT_ATTEMPTS = 3;

/**
 * Raised when the server keeps refusing a save as a conflict.
 *
 * A conflict is not a network failure: the board is written by someone else
 * and the save has already been given every chance to rebase onto it, so
 * there is nothing to wait for.
 */
class SaveConflictError extends Error {}

/**
 * The page the autosave watches for the page going away.
 *
 * The document says when the page is hidden and the window says when it is
 * being closed, so the browser hands both to the autosave as one target.
 */
export interface PageLifecycleTarget {
  readonly visibilityState: string;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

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
  /**
   * Runs a callback after a delay and hands back the means to cancel it.
   *
   * The debounce and the retry schedule both go through it, so a test can
   * drive the schedule without waiting for it.
   */
  schedule?: (callback: () => void, delayMs: number) => () => void;
  /**
   * The page the autosave watches for the page going away.
   *
   * Defaults to the document and the window of the browser the app runs in.
   */
  page?: PageLifecycleTarget | null;
  onStatusChange?: (status: SaveStatus) => void;
  onSaveSuccess?: () => void;
  onSaveError?: (error: Error) => void;
}

/**
 * A document taken for a save, with the changes that save carries.
 */
interface PendingSave {
  readonly controller: BoardCanvasController;
  readonly capture: DocumentCapture;
  readonly changes: number;
}

/**
 * Runs a callback after a delay and hands back the means to cancel it.
 */
function scheduleWithTimeout(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  return () => clearTimeout(timer);
}

/**
 * The page of the browser the app runs in.
 */
function browserPageLifecycle(): PageLifecycleTarget | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;

  return {
    get visibilityState(): string {
      return document.visibilityState;
    },
    addEventListener(type: string, listener: () => void): void {
      if (type === 'pagehide') {
        window.addEventListener(type, listener);
        return;
      }
      document.addEventListener(type, listener);
    },
    removeEventListener(type: string, listener: () => void): void {
      if (type === 'pagehide') {
        window.removeEventListener(type, listener);
        return;
      }
      document.removeEventListener(type, listener);
    },
  };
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
 * A save that fails on the way there is sent again, waiting longer before
 * every attempt, so a flaky link does not cost the author their work and does
 * not get hammered either. A save the server refuses as a conflict is not a
 * failed save: it is rebased and sent again straight away.
 *
 * The board reports itself as saved only once the server holds the work, so
 * the indicator never claims a save that has not happened yet.
 *
 * A save carries the canvas document alone. The board preview is a rendering
 * of that canvas and travels on its own schedule, so a save stays as small as
 * the canvas it carries.
 */
export class BoardAutosave {
  private readonly boardId: BoardId;
  private readonly getController: () => BoardCanvasController | null;
  private readonly debounceMs: number;
  private readonly schedule: (callback: () => void, delayMs: number) => () => void;
  private readonly page: PageLifecycleTarget | null;
  private readonly onStatusChange?: (status: SaveStatus) => void;
  private readonly onSaveSuccess?: () => void;
  private readonly onSaveError?: (error: Error) => void;

  private unsubscribe: (() => void) | null = null;
  private cancelDebounce: (() => void) | null = null;
  private cancelRetry: (() => void) | null = null;
  private stopWatchingPage: (() => void) | null = null;

  /**
   * How many changes the author has made.
   */
  private changes = 0;

  /**
   * How many of those changes the server holds.
   */
  private savedChanges = 0;

  /**
   * The save that is on its way, if there is one.
   */
  private inFlight: Promise<boolean> | null = null;

  /**
   * How many times the current failure has been retried.
   */
  private retries = 0;

  /**
   * Whether the last save was given up on.
   */
  private gaveUp = false;

  /**
   * Whether the autosave has stopped watching the canvas.
   */
  private stopped = false;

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
    this.schedule = options.schedule ?? scheduleWithTimeout;
    this.page = options.page === undefined ? browserPageLifecycle() : options.page;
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

    this.stopped = false;
    this.changes = 0;
    this.savedChanges = 0;
    this.retries = 0;
    this.gaveUp = false;
    this.setStatus('saved');

    this.unsubscribe = controller.subscribeToDocumentChanges(() => {
      this.changes += 1;

      // An edit after a save was given up on earns a fresh budget.
      if (this.gaveUp) {
        this.gaveUp = false;
        this.retries = 0;
      }

      this.setStatus('unsaved');
      this.scheduleSave();
    });

    this.watchPage();
  }

  /**
   * Stops watching the canvas and drops the scheduled work.
   */
  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.cancelDebounceTimer();
    this.cancelRetryTimer();
    this.stopWatchingPage?.();
    this.stopWatchingPage = null;
  }

  /**
   * Saves the work that has not reached the server yet, whatever the schedule says.
   *
   * The board is being left or the page is going away, so there is no later
   * chance to send the work: it goes now.
   */
  async flush(): Promise<boolean> {
    this.cancelDebounceTimer();
    this.cancelRetryTimer();

    const controller = this.getController();
    if (!controller) return true;

    let pending: PendingSave | null;
    try {
      pending = this.capturePending(controller);
    } catch (err) {
      console.error('[BoardAutosave] Failed to extract document for saving:', err);
      return false;
    }

    if (!pending) {
      await this.inFlight;
      return true;
    }

    if (this.inFlight) {
      await this.inFlight;
      this.cancelRetryTimer();

      // The save that was on its way may have carried the work already.
      if (this.savedChanges >= pending.changes) return true;
    }

    return this.send(pending);
  }

  /**
   * Saves the outstanding work right away, at the author's request.
   *
   * A save the author asks for gets a fresh retry budget.
   */
  async saveNow(): Promise<boolean> {
    this.retries = 0;
    this.gaveUp = false;
    return this.flush();
  }

  /**
   * Takes the document to send, if there is work the server does not hold.
   */
  private capturePending(controller: BoardCanvasController): PendingSave | null {
    if (this.changes <= this.savedChanges) return null;
    return {
      controller,
      capture: controller.captureDocument(),
      changes: this.changes,
    };
  }

  private scheduleSave(): void {
    if (this.stopped) return;
    this.cancelDebounceTimer();
    this.cancelDebounce = this.schedule(() => {
      this.cancelDebounce = null;
      this.requestSave();
    }, this.debounceMs);
  }

  /**
   * Starts a save unless one is on its way.
   *
   * A change that arrives while a save is in flight is not dropped: the save
   * that is on its way finds the work left over when it ends and sends it.
   */
  private requestSave(): void {
    if (this.stopped) return;
    if (this.inFlight) return;
    if (this.changes <= this.savedChanges) return;

    const controller = this.getController();
    if (!controller) return;

    let pending: PendingSave;
    try {
      pending = {
        controller,
        capture: controller.captureDocument(),
        changes: this.changes,
      };
    } catch (err) {
      console.error('[BoardAutosave] Failed to extract document for saving:', err);
      return;
    }

    void this.send(pending);
  }

  /**
   * Sends a captured document and keeps the bookkeeping straight.
   */
  private async send(pending: PendingSave): Promise<boolean> {
    const attempt = this.performSave(pending);
    this.inFlight = attempt;

    try {
      return await attempt;
    } finally {
      if (this.inFlight === attempt) this.inFlight = null;
    }
  }

  private async performSave(pending: PendingSave): Promise<boolean> {
    this.setStatus('saving');

    try {
      await this.sendSave(pending.controller, pending.capture);
    } catch (err) {
      return this.handleFailure(err);
    }

    this.savedChanges = Math.max(this.savedChanges, pending.changes);
    this.retries = 0;
    this.gaveUp = false;
    this.settle();
    return true;
  }

  /**
   * Decides what the board looks like now that a save has landed.
   *
   * A change that arrived while the save was on its way is not on the server
   * yet, so the board is not saved and another save is on its way.
   */
  private settle(): void {
    if (this.changes > this.savedChanges) {
      this.setStatus('unsaved');
      this.scheduleSave();
      return;
    }

    this.setStatus('saved');
    this.onSaveSuccess?.();
  }

  /**
   * Deals with a save that did not reach the server.
   *
   * A save that failed on the way there is worth another try: the link may
   * come back. A save the server refused as a conflict is not: it has already
   * been rebased as often as it may be.
   */
  private handleFailure(err: unknown): boolean {
    const error = err instanceof Error ? err : new Error(String(err));

    if (error instanceof SaveConflictError) {
      this.gaveUp = true;
      this.setStatus('error');
      this.onSaveError?.(error);
      return false;
    }

    if (this.retries < MAX_SAVE_RETRIES) {
      this.retries += 1;
      this.setStatus('unsaved');
      this.scheduleRetry(this.retryDelay(this.retries));
      return false;
    }

    this.gaveUp = true;
    this.setStatus('error');
    this.onSaveError?.(error);
    return false;
  }

  /**
   * How long the next attempt waits.
   *
   * The wait grows with every attempt, so a link that is down is not hammered
   * and a link that comes back is picked up again.
   */
  private retryDelay(retries: number): number {
    const delay = SAVE_RETRY_BASE_DELAY_MS * SAVE_RETRY_BACKOFF_FACTOR ** (retries - 1);
    return Math.min(delay, SAVE_RETRY_MAX_DELAY_MS);
  }

  private scheduleRetry(delayMs: number): void {
    if (this.stopped) return;
    this.cancelRetryTimer();
    this.cancelRetry = this.schedule(() => {
      this.cancelRetry = null;
      this.requestSave();
    }, delayMs);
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

    for (let attempt = 1; attempt <= MAX_CONFLICT_ATTEMPTS; attempt++) {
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

      if (attempt === MAX_CONFLICT_ATTEMPTS) {
        throw new SaveConflictError(
          'The board changed on every attempt while saving, so the save was given up on.',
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

  /**
   * Watches for the page going away.
   */
  private watchPage(): void {
    if (!this.page || this.stopWatchingPage) return;

    this.stopWatchingPage = () => {
      this.page?.removeEventListener('visibilitychange', this.handleVisibilityChange);
      this.page?.removeEventListener('pagehide', this.handlePageHide);
    };

    this.page.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.page.addEventListener('pagehide', this.handlePageHide);
  }

  /**
   * The page went into the background: the whole document still fits, so it
   * goes out in the ordinary way.
   */
  private readonly handleVisibilityChange = (): void => {
    if (this.page?.visibilityState !== 'hidden') return;
    void this.flush();
  };

  /**
   * The page is being closed: only a request the browser keeps alive can
   * still reach the server.
   */
  private readonly handlePageHide = (): void => {
    this.flushOnUnload();
  };

  /**
   * Sends the outstanding work while the page is going away.
   *
   * A keepalive request is the only one the browser lets outlive the page, and
   * it caps the body at about 64 KB, so a large board may not fit into one.
   * The page going into the background is the path that carries the whole
   * document.
   */
  private flushOnUnload(): void {
    const controller = this.getController();
    if (!controller) return;
    if (this.changes <= this.savedChanges) return;

    let capture: DocumentCapture;
    try {
      capture = controller.captureDocument();
    } catch {
      return;
    }

    void saveBoardDocumentOnUnload(this.boardId, {
      document: capture.document,
      revision: this.revision,
    }).catch(() => {
      // The browser refused the request: the body did not fit, or the page
      // went away before it could be sent.
    });
  }

  private cancelDebounceTimer(): void {
    this.cancelDebounce?.();
    this.cancelDebounce = null;
  }

  private cancelRetryTimer(): void {
    this.cancelRetry?.();
    this.cancelRetry = null;
  }

  private setStatus(status: SaveStatus): void {
    this.onStatusChange?.(status);
  }
}

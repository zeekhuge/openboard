import type { BoardId } from '@openboard/shared';
import { fetchBoardThumbnail } from './boards.js';

/**
 * Fetches the preview of a board, or null when the board has none.
 */
export type BoardThumbnailFetcher = (boardId: BoardId) => Promise<string | null>;

/**
 * Keeps the previews the dashboard has already fetched.
 *
 * The board list carries no preview, so every card asks for the one it needs.
 * A preview that has been fetched is kept: a card that is rendered again, or
 * that scrolls back into view, must not ask for it a second time.
 */
export class BoardThumbnailCache {
  private readonly thumbnails = new Map<BoardId, string | null>();
  private readonly pending = new Map<BoardId, Promise<string | null>>();
  private readonly listeners = new Map<BoardId, Set<(thumbnail: string | null) => void>>();

  constructor(private readonly fetchThumbnail: BoardThumbnailFetcher) {}

  /**
   * The preview already fetched, or undefined when none has been fetched yet.
   */
  peek(boardId: BoardId): string | null | undefined {
    return this.thumbnails.get(boardId);
  }

  /**
   * Fetches the preview of a board, or hands back the one already fetched.
   *
   * A request that failed says nothing about the preview, so nothing is
   * cached and the next card that needs the preview asks again.
   */
  load(boardId: BoardId): Promise<string | null> {
    const cached = this.thumbnails.get(boardId);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }

    const inFlight = this.pending.get(boardId);
    if (inFlight) {
      return inFlight;
    }

    const request = this.fetchThumbnail(boardId)
      .then((thumbnail) => {
        this.thumbnails.set(boardId, thumbnail);
        return thumbnail;
      })
      .catch(() => null)
      .finally(() => {
        this.pending.delete(boardId);
        this.notify(boardId);
      });

    this.pending.set(boardId, request);
    return request;
  }

  /**
   * Watches for the preview of a board to arrive.
   *
   * The listener is called at once when the preview has already been fetched.
   */
  subscribe(boardId: BoardId, listener: (thumbnail: string | null) => void): () => void {
    const listeners = this.listeners.get(boardId) ?? new Set<(thumbnail: string | null) => void>();
    listeners.add(listener);
    this.listeners.set(boardId, listeners);

    const cached = this.thumbnails.get(boardId);
    if (cached !== undefined) {
      listener(cached);
    }

    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listeners.delete(boardId);
      }
    };
  }

  /**
   * Forgets the preview of a board, so the next card that needs it asks again.
   */
  invalidate(boardId: BoardId): void {
    this.thumbnails.delete(boardId);
  }

  /**
   * Forgets every preview.
   */
  clear(): void {
    this.thumbnails.clear();
  }

  private notify(boardId: BoardId): void {
    const thumbnail = this.thumbnails.get(boardId) ?? null;
    for (const listener of this.listeners.get(boardId) ?? []) {
      listener(thumbnail);
    }
  }
}

/**
 * The previews this browser session has fetched.
 */
export const boardThumbnailCache = new BoardThumbnailCache(fetchBoardThumbnail);

/**
 * Forgets the preview of a board, so the next card that needs it asks again.
 *
 * Called when a preview has been refreshed: the dashboard must show the
 * preview the board holds now, not the one it held before.
 */
export function invalidateBoardThumbnail(boardId: BoardId): void {
  boardThumbnailCache.invalidate(boardId);
}

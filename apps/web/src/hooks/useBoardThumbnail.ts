import { useEffect, useRef, useState, type RefObject } from 'react';
import type { BoardId } from '@openboard/shared';
import { boardThumbnailCache, type BoardThumbnailCache } from '../api/boardThumbnailCache.js';

/**
 * How far ahead of the viewport a card starts asking for its preview.
 */
const PREVIEW_MARGIN = '200px';

/**
 * What an observer reports about an element.
 */
export interface ThumbnailEntry {
  readonly target: Element;
  readonly isIntersecting: boolean;
}

/**
 * The part of an intersection observer this dashboard needs.
 */
export interface ThumbnailObserver {
  observe(target: Element): void;
  unobserve(target: Element): void;
  disconnect(): void;
}

/**
 * Creates the observer that reports which cards are on screen.
 */
export type ThumbnailObserverFactory = (
  callback: (entries: ThumbnailEntry[]) => void,
) => ThumbnailObserver;

/**
 * Creates an observer that reports the elements that come into view.
 */
function createIntersectionObserver(
  callback: (entries: ThumbnailEntry[]) => void,
): ThumbnailObserver {
  if (typeof IntersectionObserver === 'undefined') {
    // Without viewport awareness every card is treated as being on screen.
    return {
      observe: (target) => callback([{ target, isIntersecting: true }]),
      unobserve: () => {},
      disconnect: () => {},
    };
  }

  return new IntersectionObserver(callback, { rootMargin: PREVIEW_MARGIN });
}

/**
 * Watches which board previews the dashboard needs.
 *
 * A card asks for its preview once it comes into view, so opening the
 * dashboard transfers the previews of the cards on screen rather than the
 * previews of every board it lists.
 */
export class BoardThumbnailViewport {
  private readonly demands = new Map<Element, BoardId>();
  private observer: ThumbnailObserver | null = null;

  constructor(
    private readonly cache: BoardThumbnailCache,
    private readonly createObserver: ThumbnailObserverFactory = createIntersectionObserver,
  ) {}

  /**
   * Asks for the preview of a board once its card comes into view.
   *
   * Returns the means to stop asking.
   */
  demand(boardId: BoardId, element: Element): () => void {
    const observer = this.ensureObserver();
    this.demands.set(element, boardId);
    observer.observe(element);

    return () => {
      this.demands.delete(element);
      observer.unobserve(element);
    };
  }

  private ensureObserver(): ThumbnailObserver {
    if (this.observer) {
      return this.observer;
    }

    this.observer = this.createObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) {
          continue;
        }

        const boardId = this.demands.get(entry.target);
        if (boardId) {
          void this.cache.load(boardId);
        }
      }
    });

    return this.observer;
  }
}

/**
 * The previews the dashboard has been asked for.
 */
export const boardThumbnailViewport = new BoardThumbnailViewport(boardThumbnailCache);

export interface UseBoardThumbnailResult<T extends HTMLElement> {
  /** The preview of the board, or null while it has not arrived. */
  readonly thumbnail: string | null;
  /** Attach to the element whose visibility decides when the preview is needed. */
  readonly elementRef: RefObject<T>;
}

/**
 * useBoardThumbnail fetches the preview of a board once its card needs one.
 *
 * The preview is fetched when the card comes into view and is then kept, so a
 * card that is rendered again does not ask for it a second time.
 */
export function useBoardThumbnail<T extends HTMLElement = HTMLDivElement>(
  boardId: BoardId,
): UseBoardThumbnailResult<T> {
  const [thumbnail, setThumbnail] = useState<string | null>(
    () => boardThumbnailCache.peek(boardId) ?? null,
  );
  const elementRef = useRef<T>(null);

  useEffect(() => {
    const unsubscribe = boardThumbnailCache.subscribe(boardId, setThumbnail);
    return unsubscribe;
  }, [boardId]);

  useEffect(() => {
    const element = elementRef.current;
    if (!element) {
      return;
    }

    if (boardThumbnailCache.peek(boardId) !== undefined) {
      return;
    }

    return boardThumbnailViewport.demand(boardId, element);
  }, [boardId]);

  return { thumbnail, elementRef };
}

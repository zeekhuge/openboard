import type { BoardDocument, BoardId } from '@openboard/shared';
import { mutatingFetch } from './client.js';

export interface BoardSavePayload {
  document: BoardDocument;
  thumbnail?: string | null;
  /**
   * The revision the save is based on.
   *
   * The server refuses a save that names a revision the board no longer holds
   * and hands the board it does hold back, so the save can be rebased and
   * retried.
   */
  revision?: number;
}

/**
 * Persists a board document through the boards API.
 *
 * The request carries the session identifier, so the live-update frame the
 * server broadcasts for this save names this session as its author.
 */
export function saveBoardDocument(
  boardId: BoardId,
  payload: BoardSavePayload,
): Promise<Response> {
  return mutatingFetch(`/api/boards/${boardId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

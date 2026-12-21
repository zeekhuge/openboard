import type { BoardDocument, BoardId } from '@openboard/shared';
import { mutatingFetch } from './client.js';

export interface BoardSavePayload {
  document: BoardDocument;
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
 *
 * The board preview is not part of a save: it is a rendering of the canvas,
 * and uploading it with every save made the save megabytes heavier than the
 * canvas it carried.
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

/**
 * Uploads the rendered preview of a board.
 *
 * The preview travels on its own, so the write touches nothing but the
 * preview: the canvas document and its revision are left as they are.
 */
export function saveBoardThumbnail(boardId: BoardId, thumbnail: string | null): Promise<Response> {
  return mutatingFetch(`/api/boards/${boardId}/thumbnail`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ thumbnail }),
  });
}

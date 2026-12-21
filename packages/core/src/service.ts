import type {
  Board,
  BoardId,
  BoardMetadata,
  BoardMetadataUpdate,
  BoardSummary,
  CreateBoardInput,
  UpdateBoardInput,
} from '@openboard/shared';
import {
  BoardNotFoundError,
  BoardRevisionConflictError,
  BoardValidationError,
} from '@openboard/shared';
import type { BoardRepository, ListBoardsOptions } from '@openboard/storage';
import { generateBoardId } from './id.js';
import { createDefaultBoardDocument } from './defaults.js';
import { isSameDocument } from './document.js';
import type { BoardEventBus } from './events.js';

/**
 * Options that attribute a board mutation to the session that authored it.
 */
export interface BoardMutationOptions {
  /**
   * Identifier of the browser session that made the change.
   *
   * Forwarded to the live-update frames so the authoring session can recognise
   * its own work. Absent for changes made outside a browser session, such as an
   * AI agent mutating the board.
   */
  authorId?: string;
}

/**
 * Options for a single board update.
 */
export interface UpdateBoardOptions extends BoardMutationOptions {
  /**
   * Human readable cause of the change, forwarded to the live-update frames.
   */
  reason?: string;
}

/**
 * Projects board metadata onto the lean fields a live-update listener acts on.
 */
function toMetadataUpdate(metadata: BoardMetadata): BoardMetadataUpdate {
  return {
    name: metadata.name,
    description: metadata.description,
    favorite: metadata.favorite,
    updatedAt: metadata.updatedAt,
    revision: metadata.revision,
  };
}

/**
 * Whether a write carries the board preview and nothing else.
 *
 * Such a write is a refresh of the preview, not a change to the board, so it
 * is applied on its own instead of rewriting the whole board.
 */
function isPreviewOnlyUpdate(input: UpdateBoardInput): boolean {
  return (
    input.thumbnail !== undefined &&
    input.document === undefined &&
    input.name === undefined &&
    input.description === undefined &&
    input.favorite === undefined
  );
}

/**
 * BoardService is the central domain service for OpenBoard.
 *
 * It is a deep module that acts as the single source of truth for all board
 * business logic across the Web UI, the MCP agent server, and the CLI.
 * It manages timestamps, default document structures, validation, and ID generation
 * without exposing these complexities to callers or knowing anything about SQLite.
 */
export class BoardService {
  private readonly repository: BoardRepository;
  private readonly eventBus?: BoardEventBus;

  constructor(repository: BoardRepository, eventBus?: BoardEventBus) {
    this.repository = repository;
    this.eventBus = eventBus;
  }

  /**
   * Lists board summaries with optional search and filtering.
   */
  async listBoards(options?: ListBoardsOptions): Promise<BoardSummary[]> {
    return this.repository.listBoards(options);
  }

  /**
   * Retrieves a full board by ID. Throws BoardNotFoundError if not found.
   */
  async getBoard(id: BoardId): Promise<Board> {
    if (!id || typeof id !== 'string' || id.trim().length === 0) {
      throw new BoardValidationError('A valid board ID is required.');
    }
    const board = await this.repository.getBoard(id.trim());
    if (!board) {
      throw new BoardNotFoundError(id);
    }
    return board;
  }

  /**
   * Retrieves only board metadata by ID.
   */
  async getBoardMetadata(id: BoardId): Promise<BoardMetadata> {
    const board = await this.getBoard(id);
    return board.metadata;
  }

  /**
   * Creates a new board with sane defaults.
   */
  async createBoard(
    input: CreateBoardInput = {},
    options: BoardMutationOptions = {},
  ): Promise<Board> {
    const now = new Date().toISOString();
    const id = generateBoardId();
    const name = input.name?.trim() || 'Untitled Board';

    const metadata: BoardMetadata = {
      id,
      name,
      createdAt: now,
      updatedAt: now,
      favorite: input.favorite ?? false,
      thumbnail: null,
      description: input.description?.trim(),
      revision: 0,
    };

    const document = input.initialDocument ?? createDefaultBoardDocument();

    const board: Board = {
      metadata,
      document,
    };

    await this.repository.createBoard(board);
    this.eventBus?.emit('board:created', { boardId: id, board, authorId: options.authorId });

    return board;
  }

  /**
   * Updates an existing board's metadata, contents, or both.
   *
   * The canvas document carries a revision that rises with every change to it.
   * A write that names the revision the board no longer holds is refused as a
   * conflict, and the board the server holds is returned with the refusal so
   * the writer can rebase onto it. A write that names no revision is applied
   * as it is.
   *
   * Emits a lean metadata frame for every update and a document frame only
   * when the canvas document actually changed.
   */
  async updateBoard(
    id: BoardId,
    input: UpdateBoardInput,
    options: UpdateBoardOptions = {},
  ): Promise<Board> {
    // A write that carries nothing but the preview refreshes the preview alone.
    if (isPreviewOnlyUpdate(input)) {
      return this.updateBoardThumbnail(id, input.thumbnail ?? null, options);
    }

    const existing = await this.getBoard(id);
    const now = new Date().toISOString();

    const documentChanged =
      input.document !== undefined && !isSameDocument(existing.document, input.document);

    // A metadata-only write never conflicts: it leaves the canvas document and
    // its revision alone, so there is nothing for it to take backwards.
    if (
      input.revision !== undefined &&
      input.document !== undefined &&
      input.revision !== existing.metadata.revision
    ) {
      throw new BoardRevisionConflictError(existing, input.revision);
    }

    const updatedMetadata: BoardMetadata = {
      ...existing.metadata,
      name:
        input.name !== undefined
          ? input.name.trim() || existing.metadata.name
          : existing.metadata.name,
      description:
        input.description !== undefined ? input.description.trim() : existing.metadata.description,
      favorite: input.favorite !== undefined ? input.favorite : existing.metadata.favorite,
      thumbnail: input.thumbnail !== undefined ? input.thumbnail : existing.metadata.thumbnail,
      updatedAt: now,
      revision: documentChanged ? existing.metadata.revision + 1 : existing.metadata.revision,
    };

    const updatedBoard: Board = {
      metadata: updatedMetadata,
      document: input.document ?? existing.document,
    };

    await this.repository.updateBoard(updatedBoard);

    this.eventBus?.emit('board:updated', {
      boardId: id,
      metadata: toMetadataUpdate(updatedMetadata),
      reason: options.reason,
      authorId: options.authorId,
    });

    if (documentChanged) {
      this.eventBus?.emit('canvas:updated', {
        boardId: id,
        document: updatedBoard.document,
        reason: options.reason,
        authorId: options.authorId,
      });
    }

    return updatedBoard;
  }

  /**
   * Refreshes the rendered preview of a board.
   *
   * The preview is a rendering of the canvas, not part of it, so the write
   * touches the preview alone: the canvas document, its revision and the
   * board's timestamp are left exactly as they are. A board on disk can
   * therefore never regress because a preview was refreshed.
   *
   * Emits a metadata frame, but no document frame: the canvas did not change.
   */
  async updateBoardThumbnail(
    id: BoardId,
    thumbnail: string | null,
    options: UpdateBoardOptions = {},
  ): Promise<Board> {
    const existing = await this.getBoard(id);

    await this.repository.updateBoardThumbnail(id, thumbnail);

    this.eventBus?.emit('board:updated', {
      boardId: id,
      metadata: toMetadataUpdate(existing.metadata),
      reason: options.reason,
      authorId: options.authorId,
    });

    return {
      metadata: { ...existing.metadata, thumbnail },
      document: existing.document,
    };
  }

  /**
   * Convenience method to rename a board.
   */
  async renameBoard(
    id: BoardId,
    newName: string,
    options: BoardMutationOptions = {},
  ): Promise<Board> {
    if (!newName || typeof newName !== 'string' || newName.trim().length === 0) {
      throw new BoardValidationError('A non-empty board name is required.');
    }
    return this.updateBoard(id, { name: newName.trim() }, options);
  }

  /**
   * Toggles the favorite status of a board.
   */
  async toggleFavorite(id: BoardId, options: BoardMutationOptions = {}): Promise<Board> {
    const existing = await this.getBoard(id);
    return this.updateBoard(
      id,
      {
        favorite: !existing.metadata.favorite,
      },
      options,
    );
  }

  /**
   * Deletes a board by ID.
   */
  async deleteBoard(id: BoardId, options: BoardMutationOptions = {}): Promise<boolean> {
    if (!id || typeof id !== 'string') {
      throw new BoardValidationError('A valid board ID is required.');
    }
    const cleanId = id.trim();
    const success = await this.repository.deleteBoard(cleanId);
    if (success) {
      this.eventBus?.emit('board:deleted', { boardId: cleanId, authorId: options.authorId });
    }
    return success;
  }

  /**
   * Restores a deleted board by ID.
   */
  async restoreBoard(id: BoardId, options: BoardMutationOptions = {}): Promise<boolean> {
    if (!id || typeof id !== 'string') {
      throw new BoardValidationError('A valid board ID is required.');
    }
    const cleanId = id.trim();
    const success = await this.repository.restoreBoard(cleanId);
    if (success) {
      this.eventBus?.emit('board:restored', { boardId: cleanId, authorId: options.authorId });
    }
    return success;
  }

  /**
   * Permanently deletes a board from storage.
   */
  async permanentDeleteBoard(id: BoardId, options: BoardMutationOptions = {}): Promise<boolean> {
    if (!id || typeof id !== 'string') {
      throw new BoardValidationError('A valid board ID is required.');
    }
    const cleanId = id.trim();
    const success = await this.repository.permanentDeleteBoard(cleanId);
    if (success) {
      this.eventBus?.emit('board:deleted', { boardId: cleanId, authorId: options.authorId });
    }
    return success;
  }

  /**
   * Duplicates an existing board with a new ID and updated timestamp.
   */
  async duplicateBoard(
    id: BoardId,
    newName?: string,
    options: BoardMutationOptions = {},
  ): Promise<Board> {
    const source = await this.getBoard(id);
    const now = new Date().toISOString();
    const newId = generateBoardId();

    const duplicatedBoard: Board = {
      metadata: {
        id: newId,
        name: newName?.trim() || `${source.metadata.name} (Copy)`,
        createdAt: now,
        updatedAt: now,
        favorite: false,
        thumbnail: source.metadata.thumbnail,
        description: source.metadata.description,
        revision: 0,
      },
      document: structuredClone(source.document),
    };

    await this.repository.createBoard(duplicatedBoard);
    this.eventBus?.emit('board:created', {
      boardId: newId,
      board: duplicatedBoard,
      authorId: options.authorId,
    });

    return duplicatedBoard;
  }
}

import type { Board } from '../domain/board.js';

/**
 * Standard error hierarchy for OpenBoard.
 */
export class OpenBoardError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code: string = 'OPENBOARD_ERROR', statusCode: number = 500) {
    super(message);
    this.name = 'OpenBoardError';
    this.code = code;
    this.statusCode = statusCode;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class BoardNotFoundError extends OpenBoardError {
  constructor(boardId: string) {
    super(`Board with ID "${boardId}" was not found.`, 'BOARD_NOT_FOUND', 404);
    this.name = 'BoardNotFoundError';
  }
}

export class BoardValidationError extends OpenBoardError {
  constructor(message: string) {
    super(message, 'BOARD_VALIDATION_ERROR', 400);
    this.name = 'BoardValidationError';
  }
}

/**
 * Raised when a write names a revision the board no longer holds.
 *
 * The board the server holds travels with the error, so the client can rebase
 * its canvas onto it and retry the write.
 */
export class BoardRevisionConflictError extends OpenBoardError {
  readonly board: Board;

  constructor(board: Board, declaredRevision: number) {
    super(
      `Board "${board.metadata.id}" is at revision ${board.metadata.revision}, not the declared revision ${declaredRevision}.`,
      'REVISION_CONFLICT',
      409,
    );
    this.name = 'BoardRevisionConflictError';
    this.board = board;
  }
}

export class StorageOperationError extends OpenBoardError {
  constructor(message: string, cause?: unknown) {
    super(message, 'STORAGE_OPERATION_ERROR', 500);
    this.name = 'StorageOperationError';
    if (cause) {
      this.cause = cause;
    }
  }
}

export class CanvasOperationError extends OpenBoardError {
  constructor(message: string, code: string = 'CANVAS_OPERATION_ERROR', statusCode: number = 400) {
    super(message, code, statusCode);
    this.name = 'CanvasOperationError';
  }
}

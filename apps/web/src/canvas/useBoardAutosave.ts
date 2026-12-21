import { useState, useEffect, useRef, useCallback } from 'react';
import type { BoardId } from '@openboard/shared';
import type { BoardCanvasController } from './controller.js';
import { BoardAutosave, type SaveStatus } from './autosave.js';

export interface UseBoardAutosaveOptions {
  boardId: BoardId;
  controller: BoardCanvasController | null;
  /**
   * The revision the document the canvas was loaded with is held at.
   *
   * The autosave takes the revision from here and keeps it from then on, so a
   * revision that arrives on a live-update frame never stands in for a
   * document the canvas does not hold.
   */
  revision?: number;
  debounceMs?: number;
  onSaveSuccess?: () => void;
  onSaveError?: (error: Error) => void;
}

export interface UseBoardAutosaveResult {
  saveStatus: SaveStatus;
  errorMessage: string | null;
  saveNow: () => Promise<boolean>;
}

/**
 * useBoardAutosave manages the debounced autosave lifecycle for a board canvas.
 *
 * It listens to document changes from the BoardCanvasController and persists
 * document snapshots to the OpenBoard HTTP API (PATCH /api/boards/:id).
 */
export function useBoardAutosave({
  boardId,
  controller,
  revision,
  debounceMs = 1000,
  onSaveSuccess,
  onSaveError,
}: UseBoardAutosaveOptions): UseBoardAutosaveResult {
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const controllerRef = useRef(controller);
  controllerRef.current = controller;

  const revisionRef = useRef(revision);
  revisionRef.current = revision;

  const onSaveSuccessRef = useRef(onSaveSuccess);
  onSaveSuccessRef.current = onSaveSuccess;

  const onSaveErrorRef = useRef(onSaveError);
  onSaveErrorRef.current = onSaveError;

  const autosaveRef = useRef<BoardAutosave | null>(null);

  useEffect(() => {
    if (!controller) return;

    setSaveStatus('saved');
    setErrorMessage(null);

    const autosave = new BoardAutosave({
      boardId,
      getController: () => controllerRef.current,
      revision: revisionRef.current,
      debounceMs,
      onStatusChange: (status) => {
        setSaveStatus(status);
        if (status === 'saving' || status === 'unsaved') {
          setErrorMessage(null);
        }
      },
      onSaveSuccess: () => onSaveSuccessRef.current?.(),
      onSaveError: (error) => {
        setErrorMessage(error.message);
        onSaveErrorRef.current?.(error);
      },
    });

    autosaveRef.current = autosave;
    autosave.start();

    return () => {
      // Leaving the board must not throw the last edits away.
      void autosave.flush();
      autosave.stop();
      autosaveRef.current = null;
    };
  }, [boardId, controller, debounceMs]);

  const saveNow = useCallback(async (): Promise<boolean> => {
    const autosave = autosaveRef.current;
    if (!autosave) return true;
    return autosave.saveNow();
  }, []);

  return {
    saveStatus,
    errorMessage,
    saveNow,
  };
}

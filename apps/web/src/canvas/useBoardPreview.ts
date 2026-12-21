import { useEffect, useRef } from 'react';
import type { BoardId } from '@openboard/shared';
import type { BoardCanvasController } from './controller.js';
import { BoardPreviewUploader } from './preview.js';

export interface UseBoardPreviewOptions {
  boardId: BoardId;
  controller: BoardCanvasController | null;
  intervalMs?: number;
  onError?: (error: Error) => void;
}

/**
 * useBoardPreview keeps the stored preview of a board in step with its canvas.
 *
 * The preview is uploaded on its own schedule rather than with every save, and
 * once more when the board view goes away, so the dashboard shows what the
 * author left behind.
 */
export function useBoardPreview({
  boardId,
  controller,
  intervalMs,
  onError,
}: UseBoardPreviewOptions): void {
  const controllerRef = useRef(controller);
  controllerRef.current = controller;

  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    if (!controller) return;

    const uploader = new BoardPreviewUploader({
      boardId,
      getController: () => controllerRef.current,
      intervalMs,
      onError: (error) => {
        console.warn('[useBoardPreview] Failed to upload the board preview:', error);
        onErrorRef.current?.(error);
      },
    });

    uploader.start();

    return () => {
      uploader.stop();
      void uploader.flush();
    };
  }, [boardId, controller, intervalMs]);
}

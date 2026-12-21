import { useEffect, useRef } from 'react';
import type { BoardDocument, BoardId, BoardMetadataUpdate } from '@openboard/shared';
import type { BoardCanvasController } from './controller.js';

export interface UseBoardLiveSyncOptions {
  boardId: BoardId;
  controller: BoardCanvasController | null;
  onBoardMetadataUpdated?: (metadata: BoardMetadataUpdate) => void;
  onRemoteCanvasUpdated?: (doc: BoardDocument) => void;
}

export interface OpenLiveSyncOptions {
  boardId: BoardId;
  getController: () => BoardCanvasController | null;
  onBoardMetadataUpdated?: (metadata: BoardMetadataUpdate) => void;
  onRemoteCanvasUpdated?: (doc: BoardDocument) => void;
}

export interface LiveSyncConnection {
  close(): void;
}

/**
 * Opens the live-update stream for a board and routes incoming frames.
 *
 * The canvas document only ever arrives in a document frame; a metadata frame
 * carries board metadata alone and never a document.
 */
export function openLiveSync(options: OpenLiveSyncOptions): LiveSyncConnection | null {
  if (!options.boardId || typeof EventSource === 'undefined') {
    return null;
  }

  let eventSource: EventSource | null = null;

  try {
    eventSource = new EventSource(`/api/boards/${options.boardId}/live`);

    eventSource.onmessage = (event) => {
      try {
        const payload = JSON.parse(event.data);

        if (payload?.type === 'canvas_updated' && payload.document) {
          const controller = options.getController();
          if (controller) {
            controller.mergeRemoteDocument(payload.document);
          }
          options.onRemoteCanvasUpdated?.(payload.document);
        } else if (payload?.type === 'board_updated' && payload.metadata) {
          options.onBoardMetadataUpdated?.(payload.metadata);
        }
      } catch (parseErr) {
        console.warn('[useBoardLiveSync] Failed to parse SSE event:', parseErr);
      }
    };

    eventSource.onerror = () => {
      // SSE automatically attempts reconnection on network drops
    };
  } catch (err) {
    console.warn('[useBoardLiveSync] Failed to initialize EventSource:', err);
  }

  return {
    close: () => {
      eventSource?.close();
      eventSource = null;
    },
  };
}

/**
 * useBoardLiveSync manages the Server-Sent Events (SSE) connection to OpenBoard server.
 *
 * When an external AI agent creates, modifies, or deletes whiteboard content via MCP,
 * this hook receives real-time update notifications and merges the remote document
 * into the active tldraw store without interrupting the user's viewport or camera.
 */
export function useBoardLiveSync({
  boardId,
  controller,
  onBoardMetadataUpdated,
  onRemoteCanvasUpdated,
}: UseBoardLiveSyncOptions): void {
  const controllerRef = useRef(controller);
  controllerRef.current = controller;

  const onMetadataRef = useRef(onBoardMetadataUpdated);
  onMetadataRef.current = onBoardMetadataUpdated;

  const onCanvasRef = useRef(onRemoteCanvasUpdated);
  onCanvasRef.current = onRemoteCanvasUpdated;

  useEffect(() => {
    const connection = openLiveSync({
      boardId,
      getController: () => controllerRef.current,
      onBoardMetadataUpdated: (metadata) => onMetadataRef.current?.(metadata),
      onRemoteCanvasUpdated: (doc) => onCanvasRef.current?.(doc),
    });

    return () => {
      connection?.close();
    };
  }, [boardId]);
}

import type { BoardSummary, Board } from './board.js';

/**
 * Health check response schema.
 */
export interface HealthCheckResponse {
  status: 'ok' | 'error';
  name: string;
  version: string;
  uptime?: number;
  timestamp?: string;
}

/**
 * Standard API response envelope.
 */
export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export type BoardListResponse = ApiResponse<BoardSummary[]>;
export type BoardResponse = ApiResponse<Board>;

/**
 * Header carrying the identifier of the browser session that authored a change.
 *
 * The server copies the value onto the live-update frames it broadcasts, so the
 * authoring session can recognise its own work and skip re-applying it.
 */
export const CLIENT_ID_HEADER = 'x-openboard-client-id';

import { CLIENT_ID_HEADER } from '@openboard/shared';
import type { Request } from 'express';

const MAX_CLIENT_ID_LENGTH = 128;

/**
 * Reads the identifier of the browser session that made a request.
 *
 * The value identifies the author of a change so the live-update frames can
 * carry it and the authoring session can skip re-applying its own work.
 * Requests without the header, such as those from an AI agent, are unattributed.
 */
export function readClientId(req: Request): string | undefined {
  const raw = req.headers[CLIENT_ID_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  return trimmed.slice(0, MAX_CLIENT_ID_LENGTH);
}

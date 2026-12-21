import type { NextFunction, Request, Response } from 'express';

/**
 * Lets an event stream travel compressed.
 *
 * The compression middleware leaves a response alone when it advertises
 * `Cache-Control: no-transform`, the directive that asks intermediaries to
 * leave the payload as they received it. That directive binds intermediaries,
 * not the origin server: the origin still picks the content coding, and a
 * proxy that passes the encoded body through untouched preserves it.
 *
 * Hiding the directive from the middleware's header lookup keeps it on the
 * wire and still lets the frames travel encoded.
 */
export function compressEventStream(
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  const getHeader = res.getHeader.bind(res);
  res.getHeader = (name: string): number | string | string[] | undefined => {
    const value = getHeader(name);
    if (typeof value !== 'string' || name.toLowerCase() !== 'cache-control') {
      return value;
    }
    return value
      .split(',')
      .map((directive) => directive.trim())
      .filter((directive) => directive.length > 0 && !/^no-transform$/i.test(directive))
      .join(', ');
  };
  next();
}

/**
 * Pushes what the compression middleware has buffered to the client.
 *
 * The middleware patches `res.flush()` to flush the compressed stream; without
 * it a frame waits in the compressor's buffer until the buffer fills.
 */
export function flushEventStream(res: Response): void {
  (res as Response & { flush?: () => void }).flush?.();
}

import { Request, Response, NextFunction } from 'express';

const PRIVATE_NO_STORE = 'private, no-store';

/**
 * Set conservative cache headers.
 *
 * This server only produces API responses and tracked redirects, none of which
 * a CDN may store, so nothing is cacheable unless a handler says otherwise.
 *
 * Handlers can still set their own Cache-Control, but shared caching is refused
 * at send time for responses that belong to a user and for redirects: a cached
 * redirect would never reach us, and its clicks would go uncounted.
 */
export const cdnMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  res.setHeader('Cache-Control', PRIVATE_NO_STORE);

  const writeHead = res.writeHead;
  res.writeHead = function (this: Response, ...args: unknown[]) {
    if (!res.headersSent) {
      const isRedirect = res.statusCode >= 300 && res.statusCode < 400 && res.statusCode !== 304;
      const isPersonal = Boolean(
        req.headers.authorization || req.headers.cookie || res.getHeader('Set-Cookie')
      );
      const isShared = /\b(public|s-maxage)\b/i.test(String(res.getHeader('Cache-Control') ?? ''));

      if (isShared && (isRedirect || isPersonal)) {
        res.setHeader('Cache-Control', PRIVATE_NO_STORE);
      }
    }
    return Reflect.apply(writeHead, this, args) as Response;
  } as typeof res.writeHead;

  next();
};

import { Request, Response, NextFunction } from 'express';
import type { Error as MongooseError } from 'mongoose';
import { AppError, sendErrorResponse } from '../utils/errorHandler';
import { logger } from '../utils/logger';

const SENSITIVE_QUERY_PARAMS = new Set([
  'pwd',
  'password',
  'token',
  'accesstoken',
  'refreshtoken',
  'code',
  'state',
]);

const isSensitiveParam = (rawName: string): boolean => {
  let name = rawName;
  try {
    name = decodeURIComponent(rawName);
  } catch {
    // Not decodable: compare it as it is
  }
  return SENSITIVE_QUERY_PARAMS.has(name.split('[')[0].toLowerCase());
};

/** Hide the values of secrets carried in a URL. Use for every URL that is logged. */
export const redactUrl = (url: string): string => {
  const [path, ...rest] = url.replace(/(\/verify-email\/)[^/?#]+/i, '$1[REDACTED]').split('?');
  if (rest.length === 0) {
    return path;
  }
  const query = rest
    .join('?')
    .split('&')
    .map((pair) => {
      const name = pair.split('=', 1)[0];
      return isSensitiveParam(name) ? `${name}=[REDACTED]` : pair;
    })
    .join('&');
  return `${path}?${query}`;
};

/**
 * Errors Express and its body parsers raise for bad requests (malformed JSON,
 * oversized body, undecodable path...). `expose` tells them apart from other
 * errors with a status, e.g. a failed call to another server.
 */
const toClientError = (err: Error): AppError | null => {
  const { status, expose, type } = err as Error & {
    status?: unknown;
    expose?: unknown;
    type?: unknown;
  };
  if (typeof status !== 'number' || status < 400 || status > 499) {
    return null;
  }
  if (expose !== true && !(err instanceof URIError)) {
    return null;
  }
  const message = type === 'entity.parse.failed' ? 'Malformed JSON in request body' : err.message;
  return new AppError(message, status);
};

/** Mongoose messages without model names and cast internals */
const describeValidationError = (err: Error): string => {
  const { errors } = err as Partial<MongooseError.ValidationError>;
  if (!errors) {
    return err.message;
  }
  return Object.values(errors)
    .map((error) => (error.name === 'CastError' ? `Invalid ${error.path}` : error.message))
    .join(', ');
};

/** The error to answer with, or null for a failure on our side that nobody anticipated */
const toAppError = (err: Error): AppError | null => {
  // Mongoose validation errors
  if (err.name === 'ValidationError') {
    return new AppError(describeValidationError(err), 400);
  }
  // Mongoose cast errors (e.g. a malformed ObjectId)
  if (err.name === 'CastError') {
    return new AppError(`Invalid ${(err as MongooseError.CastError).path}`, 400);
  }
  // MongoDB duplicate key errors (single and bulk writes)
  if ((err as { code?: unknown }).code === 11000) {
    return new AppError('Duplicate field value entered', 409);
  }
  // JWT errors
  if (err.name === 'JsonWebTokenError' || err.name === 'NotBeforeError') {
    return new AppError('Invalid token', 401);
  }
  if (err.name === 'TokenExpiredError') {
    return new AppError('Token expired', 401);
  }
  return err instanceof AppError ? err : toClientError(err);
};

/** Shorten email addresses to their first letter and domain; %40 is an @ in a URL */
const maskEmails = (text: string): string =>
  text.replace(
    /([^\s"'`<>(),;:/?&=@]{1,64}?)(@|%40)(?=[\w-]+\.)/gi,
    (_match, local: string, at: string) => `${local[0]}***${at}`
  );

/** One line of an error message, without the submitted values Joi and Mongoose quote in it */
const toLogMessage = (message: string): string =>
  maskEmails(message)
    .replace(/ with value ".*"/gs, ' with value [REDACTED]')
    .replace(/\(`.*?`\)/gs, '([REDACTED])')
    .replace(/\s+/g, ' ')
    .slice(0, 500);

const MAX_CAUSES = 3;

/** What an error was translated from, outermost first */
const getCauses = (error: Error): Error[] => {
  const causes: Error[] = [];
  let { cause } = error;
  while (cause !== undefined && cause !== null && causes.length < MAX_CAUSES) {
    const current: Error = cause instanceof Error ? cause : new Error(String(cause));
    causes.push(current);
    cause = current.cause;
  }
  return causes;
};

const getName = ({ name, constructor }: Error): string =>
  toLogMessage(name && name !== 'Error' ? name : constructor.name);

const describeError = (error: Error): string =>
  `${getName(error)}: ${toLogMessage(error.message)}`;

/** The frames only: the text before them repeats the message, unredacted */
const getStackFrames = (error: Error): string =>
  (error.stack ?? '')
    .split('\n')
    .filter((line) => /^\s+at /.test(line))
    .map((line) => `\n${maskEmails(line)}`)
    .join('');

/** Stack of an error and the errors behind it, with the frames of the first and the last */
const describeStack = (error: Error): string => {
  const causes = getCauses(error);
  return [
    describeError(error) + getStackFrames(error),
    ...causes.map(
      (cause, index) =>
        describeError(cause) + (index === causes.length - 1 ? getStackFrames(cause) : '')
    ),
  ].join('\nCaused by: ');
};

/** Name and code of the direct cause, for the line of an expected outcome */
const describeCause = (error: Error): string => {
  const [cause] = getCauses(error) as Array<Error & { code?: unknown }>;
  if (!cause) return '';
  const { code } = cause;
  const suffix = typeof code === 'string' || typeof code === 'number' ? ` ${code}` : '';
  return ` (cause: ${getName(cause)}${toLogMessage(suffix)})`;
};

/**
 * Log a failed request. This is the only place that does: code that throws, or
 * passes an error on, must not log it as well.
 *
 * What a client can cause is one `info` line, or `warn` for a security event.
 * Everything else is an `error` with a stack and the errors that caused it.
 */
export const logFailure = (error: unknown, req: Request): void => {
  const err = error instanceof Error ? error : new Error(String(error));
  const known = toAppError(err);
  const status = known?.statusCode ?? 500;
  const code = known ? (known.code ?? known.constructor.name) : 'INTERNAL_SERVER_ERROR';
  const event = known?.logContext?.event;
  const userId = known?.logContext?.userId ?? (req as { user?: { id?: string } }).user?.id;
  const path = maskEmails(redactUrl(req.originalUrl || req.url));

  const line = [
    `${req.method} ${path} ${status} ${code}`,
    ...(event ? [`event=${event}`] : []),
    ...(userId ? [`user=${userId}`] : []),
    `- ${toLogMessage((known ?? err).message)}`,
  ].join(' ');
  const details = { method: req.method, path, status, code, userId, event };

  if (!known?.isOperational || status >= 500) {
    logger.error(line, { ...details, stack: describeStack(err) });
  } else if (event) {
    logger.warn(line + describeCause(err), details);
  } else {
    logger.info(line + describeCause(err), details);
  }
};

// Global error handling middleware
export const errorHandler = (
  err: Error | AppError,
  req: Request,
  res: Response,
  _next: NextFunction
): void => {
  logFailure(err, req);

  // Too late for an error response. Express would close the connection as well,
  // but log the error a second time, unredacted.
  if (res.headersSent) {
    req.socket.destroy();
    return;
  }

  sendErrorResponse(res, toAppError(err) ?? err);
};

// 404 Not Found middleware
export const notFound = (req: Request, _res: Response, next: NextFunction): void => {
  const error = new AppError(`Route not found - ${redactUrl(req.originalUrl)}`, 404);
  next(error);
};

// Async handler wrapper to catch errors in async route handlers
export const asyncHandler = (
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void | Response>
) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res, next)).catch((err) => next(err));
  };
};

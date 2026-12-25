import { Response } from 'express';

export class AppError extends Error {
  statusCode: number;
  isOperational: boolean;
  /** Machine-readable code for the response; defaults to the class name */
  code?: string;
  /**
   * For the log line only. An error with a stable `event` name is a security event:
   * it is logged as a warning, which can be alerted on.
   */
  logContext?: { event?: string; userId?: string };

  constructor(message: string, statusCode: number) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;

    Error.captureStackTrace(this, this.constructor);
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super(message, 400);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Unauthorized') {
    super(message, 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden') {
    super(message, 403);
  }
}

export class AccountBannedError extends ForbiddenError {
  code = 'ACCOUNT_BANNED';

  constructor() {
    super('This account has been suspended');
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(message, 404);
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(message, 409);
  }
}

export class InternalServerError extends AppError {
  constructor(message = 'Internal server error') {
    super(message, 500);
  }
}

export const sendErrorResponse = (
  res: Response,
  error: AppError | Error,
  statusCode = 500
): void => {
  if (error instanceof AppError) {
    res.status(error.statusCode).json({
      success: false,
      error: {
        code: error.code ?? error.constructor.name,
        message: error.message,
      },
    });
  } else {
    res.status(statusCode).json({
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message:
          process.env.NODE_ENV === 'production' ? 'An unexpected error occurred' : error.message,
      },
    });
  }
};

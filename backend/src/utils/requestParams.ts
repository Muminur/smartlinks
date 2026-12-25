import { Request } from 'express';
import { ValidationError } from './errorHandler';

/**
 * Route parameters are typed `string | string[]` in Express 5 because wildcard
 * segments (`/*name`) produce arrays. Named segments (`/:name`) always yield a
 * string, so anything else is rejected rather than joined or truncated.
 */

/** Returns the parameter if it is a string, otherwise `undefined`. */
export const getStringParam = (req: Request, name: string): string | undefined => {
  const value = req.params[name];
  return typeof value === 'string' ? value : undefined;
};

/** Returns the parameter, or throws a ValidationError if it is missing or not a string. */
export const getRequiredParam = (req: Request, name: string): string => {
  const value = getStringParam(req, name);
  if (!value) {
    throw new ValidationError(`Invalid or missing route parameter: ${name}`);
  }
  return value;
};

import { Request, Response, NextFunction } from 'express';
import Joi from 'joi';
import { ValidationError } from '../utils/errorHandler';

/**
 * Validation schemas for different parts of the request
 */
interface ValidationSchemas {
  body?: Joi.ObjectSchema;
  query?: Joi.ObjectSchema;
  params?: Joi.ObjectSchema;
}

/**
 * Replace req.query with validated values. Express 5 defines `query` as a getter
 * on the request prototype, so a plain assignment throws; an own property
 * shadows it for every later handler.
 */
export const setValidatedQuery = (req: Request, value: Request['query']): void => {
  Object.defineProperty(req, 'query', {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  });
};

/**
 * Combined validation middleware that can validate body, query, and params
 * @param schemas - Object containing schemas for body, query, and/or params
 */
export const validateRequest = (schemas: Joi.ObjectSchema | ValidationSchemas) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const errors: string[] = [];
    // Express 5 leaves req.body undefined without a body, and Joi accepts undefined
    const requestBody: unknown = req.body ?? {};

    // Handle legacy single schema (body validation)
    if (Joi.isSchema(schemas)) {
      const { error } = (schemas as Joi.ObjectSchema).validate(requestBody, {
        abortEarly: false,
        stripUnknown: true,
      });

      if (error) {
        const errorMessage = error.details.map((detail) => detail.message).join(', ');
        next(new ValidationError(errorMessage));
        return;
      }

      next();
      return;
    }

    // Handle combined schemas object
    const { body, query, params } = schemas as ValidationSchemas;

    // Validate params
    if (params) {
      const { error } = params.validate(req.params, {
        abortEarly: false,
        stripUnknown: false, // Don't strip params
      });

      if (error) {
        errors.push(...error.details.map((detail) => `params: ${detail.message}`));
      }
    }

    // Validate query
    if (query) {
      const { error, value } = query.validate(req.query, {
        abortEarly: false,
        stripUnknown: true,
      });

      if (error) {
        errors.push(...error.details.map((detail) => `query: ${detail.message}`));
      } else {
        // Update query with validated/transformed values
        setValidatedQuery(req, value);
      }
    }

    // Validate body
    if (body) {
      const { error, value } = body.validate(requestBody, {
        abortEarly: false,
        stripUnknown: true,
      });

      if (error) {
        errors.push(...error.details.map((detail) => `body: ${detail.message}`));
      } else {
        // Update body with validated/transformed values
        req.body = value;
      }
    }

    if (errors.length > 0) {
      next(new ValidationError(errors.join(', ')));
      return;
    }

    next();
  };
};

export const validateQuery = (schema: Joi.ObjectSchema) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const { error } = schema.validate(req.query, {
      abortEarly: false,
      stripUnknown: true,
    });

    if (error) {
      const errorMessage = error.details.map((detail) => detail.message).join(', ');
      next(new ValidationError(errorMessage));
      return;
    }

    next();
  };
};

export const validateParams = (schema: Joi.ObjectSchema) => {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const { error } = schema.validate(req.params, {
      abortEarly: false,
      stripUnknown: true,
    });

    if (error) {
      const errorMessage = error.details.map((detail) => detail.message).join(', ');
      next(new ValidationError(errorMessage));
      return;
    }

    next();
  };
};

import Joi from 'joi';

/**
 * Rendering options. SVG output is scalable and always uses the server's
 * defaults, so the other options are only accepted for raster formats.
 */
const forRaster = (schema: Joi.Schema): Joi.Schema =>
  schema.when('format', { is: 'svg', then: Joi.forbidden() });

const qrOptions = {
  format: Joi.string().valid('png', 'svg', 'base64').default('png'),
  size: forRaster(Joi.number().integer().min(64).max(1024)),
  margin: forRaster(Joi.number().integer().min(0).max(10)),
  errorCorrectionLevel: forRaster(Joi.string().valid('L', 'M', 'Q', 'H')),
};

/**
 * Validation schema for rendering the QR code of a link (query parameters)
 */
export const linkQrQuerySchema = Joi.object(qrOptions);

/**
 * Validation schema for encoding an arbitrary URL
 */
export const generateQrSchema = Joi.object({
  url: Joi.string()
    .trim()
    .max(2048)
    .uri({ scheme: ['http', 'https'] })
    .required()
    .messages({
      'string.uri': 'Please provide a valid HTTP or HTTPS URL',
      'any.required': 'URL is required',
    }),
  ...qrOptions,
}).required();

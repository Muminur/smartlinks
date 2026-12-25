import Joi from 'joi';
import { shortenUrlSchema } from './link.validation';

export const MAX_BATCH_SIZE = 100;

const linkIds = Joi.array()
  .items(
    Joi.string()
      .trim()
      .lowercase()
      .pattern(/^[0-9a-f]{24}$/)
      .messages({ 'string.pattern.base': 'Invalid link ID format' })
  )
  .min(1)
  .max(MAX_BATCH_SIZE)
  .required()
  .messages({
    'array.min': 'At least one link ID must be provided',
    'array.max': `Cannot process more than ${MAX_BATCH_SIZE} links at once`,
    'any.required': 'linkIds is required',
  });

/**
 * Validation schema for activating or deactivating links
 */
export const batchStatusSchema = Joi.object({
  linkIds,
  isActive: Joi.boolean().required(),
}).required();

/**
 * Validation schema for adding tags to links
 */
export const batchTagsSchema = Joi.object({
  linkIds,
  tags: Joi.array().items(Joi.string().trim().min(1).max(50)).min(1).max(10).required(),
}).required();

/**
 * Validation schema for deleting links
 */
export const batchDeleteSchema = Joi.object({
  linkIds,
  hard: Joi.boolean().default(false),
}).required();

/**
 * Validation schema for an import request. Rows are validated one by one with
 * importRowSchema, so that a bad row does not fail the others.
 */
export const batchImportSchema = Joi.object({
  links: Joi.array().items(Joi.any()).min(1).max(MAX_BATCH_SIZE).required().messages({
    'array.min': 'At least one link must be provided',
    'array.max': `Cannot import more than ${MAX_BATCH_SIZE} links at once`,
    'any.required': 'links is required',
  }),
}).required();

/** Empty spreadsheet cells mean "not set" */
const optionalCell = (field: string): Joi.Schema =>
  shortenUrlSchema.extract(field).empty(Joi.valid('', null));

/**
 * Validation schema for one imported link: the rules of single link creation.
 * Other fields are refused rather than ignored, so that nobody ends up with,
 * say, an unprotected link after importing one with a password.
 */
export const importRowSchema = Joi.object({
  originalUrl: (shortenUrlSchema.extract('originalUrl') as Joi.StringSchema).max(8192),
  customSlug: optionalCell('customSlug'),
  title: optionalCell('title'),
  description: optionalCell('description'),
  tags: optionalCell('tags'),
  expiresAt: optionalCell('expiresAt'),
})
  .required()
  .messages({ 'object.base': 'Each link must be an object' });

/** Fields a link export contains, in order */
export const LINK_EXPORT_FIELDS = [
  'slug',
  'shortUrl',
  'originalUrl',
  'title',
  'description',
  'tags',
  'clicks',
  'isActive',
  'expiresAt',
  'maxClicks',
  'createdAt',
  'updatedAt',
] as const;

const commaSeparated = (item: Joi.StringSchema, max: number): Joi.Schema => {
  const schema = Joi.array().items(item).min(1).max(max);
  return Joi.string().custom((value: string) => {
    const { error, value: items } = schema.validate(value.split(',').map((part) => part.trim()));
    if (error) throw error;
    return [...new Set(items as string[])];
  });
};

/**
 * Validation schema for exporting links (query parameters)
 */
export const batchExportSchema = Joi.object({
  format: Joi.string().valid('csv', 'json').default('csv'),
  linkIds: commaSeparated(
    Joi.string()
      .lowercase()
      .pattern(/^[0-9a-f]{24}$/),
    MAX_BATCH_SIZE
  ).messages({
    'any.custom': `linkIds must be 1 to ${MAX_BATCH_SIZE} link IDs separated by commas`,
    'string.empty': 'linkIds must not be empty; leave it out to export all links',
  }),
  fields: commaSeparated(
    Joi.string().valid(...LINK_EXPORT_FIELDS),
    LINK_EXPORT_FIELDS.length
  ).messages({ 'any.custom': `fields must be one or more of: ${LINK_EXPORT_FIELDS.join(', ')}` }),
}).required();

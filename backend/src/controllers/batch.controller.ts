import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import Link from '../models/link.model';
import { AuthRequest } from '../middleware/auth.middleware';
import { LINK_EXPORT_FIELDS, importRowSchema } from '../middleware/batch.validation';
import { CreateLinkData, linkService } from '../services/link.service';
import { ApiResponse } from '../types';
import {
  AppError,
  ConflictError,
  ForbiddenError,
  UnauthorizedError,
  ValidationError,
} from '../utils/errorHandler';
import {
  DownloadFormat,
  datedFilename,
  sendDownload,
  toCsvChunks,
  toJsonChunks,
} from '../utils/exportUtils';
import { logger } from '../utils/logger';
import { invalidateUserLinksCache } from './link.controller';

const CONCURRENCY = 10;
const MAX_TAGS_PER_LINK = 10;
const MAX_EXPORT_LINKS = 25000;

interface OwnedLink {
  id: string;
  tags: string[];
}

interface BatchItemError {
  code: string;
  message: string;
}

interface BatchItemResult {
  linkId: string;
  success: boolean;
  error?: BatchItemError;
}

interface ImportRowResult {
  index: number;
  success: boolean;
  linkId?: string;
  slug?: string;
  shortUrl?: string;
  /** The URL was already shortened: this is the existing link, unchanged */
  duplicate?: boolean;
  error?: BatchItemError;
}

type BatchOperation = (links: OwnedLink[], userId: string) => Promise<BatchItemResult[]>;

const describeError = (error: unknown): BatchItemError =>
  error instanceof AppError
    ? { code: error.code ?? error.constructor.name, message: error.message }
    : { code: 'INTERNAL_SERVER_ERROR', message: 'The operation failed for this link' };

/**
 * An item's failure ends up in the response, not in the error middleware. What the
 * caller can cause is only reported to them; anything else has to be logged here.
 */
const logUnexpected = (item: string, error: unknown): void => {
  if (!(error instanceof AppError) || error.statusCode >= 500) {
    logger.error(`Batch operation failed for ${item}:`, error);
  }
};

const toFailure = (linkId: string, error: unknown): BatchItemResult => ({
  linkId,
  success: false,
  error: describeError(error),
});

const getUserId = (req: Request): string => {
  const userId = (req as AuthRequest).user?.id;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }
  return userId;
};

/**
 * Apply an operation to each link, a few at a time, collecting failures
 */
const forEachLink = async (
  links: OwnedLink[],
  operation: (link: OwnedLink) => Promise<unknown>,
  concurrency = CONCURRENCY
): Promise<BatchItemResult[]> => {
  const results: BatchItemResult[] = [];

  for (let i = 0; i < links.length; i += concurrency) {
    const chunk = links.slice(i, i + concurrency).map(async (link): Promise<BatchItemResult> => {
      try {
        await operation(link);
        return { linkId: link.id, success: true };
      } catch (error) {
        logUnexpected(`link ${link.id}`, error);
        return toFailure(link.id, error);
      }
    });
    results.push(...(await Promise.all(chunk)));
  }

  return results;
};

/**
 * Build a controller that runs an operation on the caller's own links and
 * reports the outcome for every requested ID. IDs that do not exist and links
 * of other users are reported identically.
 */
const createBatchController =
  (getOperation: (body: Request['body']) => BatchOperation) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = getUserId(req);

      const linkIds = [...new Set(req.body.linkIds as string[])];
      const documents = await Link.find({
        _id: { $in: linkIds },
        userId: new Types.ObjectId(userId),
      })
        .select('tags')
        .lean();
      const links = documents.map((link) => ({
        id: String(link._id),
        tags: link.tags ?? [],
      }));

      const processed = new Map<string, BatchItemResult>();
      if (links.length > 0) {
        for (const result of await getOperation(req.body)(links, userId)) {
          processed.set(result.linkId, result);
        }

        // The link service has dropped the cached copies of the links themselves
        await invalidateUserLinksCache(userId);
      }

      const results = linkIds.map(
        (linkId): BatchItemResult =>
          processed.get(linkId) ?? {
            linkId,
            success: false,
            error: { code: 'NotFoundError', message: 'Link not found' },
          }
      );
      const succeeded = results.filter((result) => result.success).length;

      const response: ApiResponse = {
        success: true,
        data: { total: results.length, succeeded, failed: results.length - succeeded, results },
        message: `${succeeded} of ${results.length} link(s) processed`,
      };

      res.status(200).json(response);
    } catch (error) {
      next(error);
    }
  };

/**
 * Activate or deactivate links
 * POST /api/batch/links/status
 */
export const batchStatusController = createBatchController(
  ({ isActive }) =>
    (links, userId) =>
      forEachLink(
        links,
        (link) => linkService.updateLink(link.id, userId, { isActive }),
        // Activating checks the plan's quota before using it up; in parallel,
        // several links would pass the check on the strength of the same free slot
        isActive ? 1 : CONCURRENCY
      )
);

/**
 * Add tags to links, keeping their existing ones
 * POST /api/batch/links/tags
 */
export const batchTagsController = createBatchController(
  ({ tags }) =>
    (links, userId) =>
      forEachLink(links, async (link) => {
        const merged = [...new Set([...link.tags, ...(tags as string[])])];
        if (merged.length > MAX_TAGS_PER_LINK) {
          throw new ValidationError(`Cannot have more than ${MAX_TAGS_PER_LINK} tags`);
        }
        await linkService.updateLink(link.id, userId, { tags: merged });
      })
);

/**
 * Deactivate links, or delete them permanently
 * POST /api/batch/links/delete
 */
export const batchDeleteController = createBatchController(
  ({ hard }) =>
    async (links, userId) => {
      await linkService.bulkDeleteLinks(
        links.map((link) => link.id),
        userId,
        hard
      );
      return links.map((link) => ({ linkId: link.id, success: true }));
    }
);

/**
 * The link service, except that it does not fetch the destination pages for
 * their titles and images: an import would make up to 100 slow outbound
 * requests. Everything else about creating a link is unchanged.
 */
const importService = Object.create(linkService, {
  extractMetadata: { value: async () => ({}) },
}) as typeof linkService;

const isDuplicateKey = (error: unknown): boolean => (error as { code?: unknown })?.code === 11000;

/**
 * Create links from a list, one at a time and in order
 */
const importRows = async (userId: string, rows: unknown[]): Promise<ImportRowResult[]> => {
  const startedAt = new Date();
  const seen = new Set<string>();
  const results: ImportRowResult[] = [];
  let quotaError: BatchItemError | undefined;

  for (const [index, row] of rows.entries()) {
    if (quotaError) {
      results.push({ index, success: false, error: quotaError });
      continue;
    }

    try {
      const { error: invalid, value } = importRowSchema.validate(row, { abortEarly: false });
      if (invalid) {
        throw new ValidationError(invalid.details.map((detail) => detail.message).join(', '));
      }

      // Like single creation, this returns the existing link for a known URL
      const link = await importService.shortenUrl(userId, value as CreateLinkData);
      const linkId = String(link._id);
      const isExisting = seen.has(linkId) || (link.createdAt ?? startedAt) < startedAt;
      seen.add(linkId);

      results.push({
        index,
        success: true,
        linkId,
        slug: link.slug,
        shortUrl: link.shortUrl,
        ...(isExisting && { duplicate: true }),
      });
    } catch (cause) {
      const error = isDuplicateKey(cause)
        ? new ConflictError('This slug is already in use. Please choose a different one.')
        : cause;
      logUnexpected(`import row ${index} of user ${userId}`, error);
      if (error instanceof ForbiddenError) {
        const { allowed, reason } = await linkService.checkQuota(userId);
        if (!allowed) {
          quotaError = { code: 'QUOTA_EXCEEDED', message: reason ?? error.message };
        }
      }
      results.push({
        index,
        success: false,
        error: quotaError ?? describeError(error),
      });
    }
  }

  return results;
};

/**
 * Import links
 * POST /api/batch/links/import
 */
export const batchImportController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = getUserId(req);
    const results = await importRows(userId, req.body.links);
    await invalidateUserLinksCache(userId);

    const succeeded = results.filter((result) => result.success).length;
    const response: ApiResponse = {
      success: true,
      data: { total: results.length, succeeded, failed: results.length - succeeded, results },
      message: `${succeeded} of ${results.length} link(s) imported`,
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

type LinkExportField = (typeof LINK_EXPORT_FIELDS)[number];
type LinkExportRow = Partial<Record<LinkExportField, unknown>>;

/**
 * Download the user's links, newest first
 * GET /api/batch/links/export
 */
export const batchExportController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = getUserId(req);
    const {
      format,
      linkIds,
      fields = LINK_EXPORT_FIELDS,
    } = req.query as unknown as {
      format: DownloadFormat;
      linkIds?: string[];
      fields?: readonly LinkExportField[];
    };

    const query = {
      userId: new Types.ObjectId(userId),
      ...(linkIds && { _id: { $in: linkIds } }),
    };
    const total = await Link.countDocuments(query);

    const readLinks = async function* (): AsyncGenerator<LinkExportRow> {
      // Only the listed fields are loaded, so nothing internal can slip out
      const cursor = Link.find(query)
        .sort({ createdAt: -1 })
        .limit(MAX_EXPORT_LINKS)
        .select({ _id: 0, ...Object.fromEntries(fields.map((field) => [field, 1])) })
        .lean()
        .cursor({ batchSize: 500 });
      try {
        for await (const link of cursor) {
          const values = link as LinkExportRow;
          yield Object.fromEntries(fields.map((field) => [field, values[field] ?? null]));
        }
      } finally {
        await cursor.close();
      }
    };

    await sendDownload(
      res,
      {
        filename: datedFilename('links', format, total > MAX_EXPORT_LINKS),
        format,
        total,
        limit: MAX_EXPORT_LINKS,
      },
      format === 'csv'
        ? toCsvChunks(
            readLinks(),
            fields.map((field) => [field, field])
          )
        : toJsonChunks(readLinks(), total)
    );
  } catch (error) {
    next(error);
  }
};

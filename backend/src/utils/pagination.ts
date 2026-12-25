import { FilterQuery, Model, Types } from 'mongoose';
import { ValidationError } from './errorHandler';

/**
 * Cursor (keyset) pagination.
 *
 * Two cursor formats are understood:
 * - sorting by `_id`: base64 of the ObjectId (see encodeCursor/decodeCursor)
 * - sorting by any other field: base64url JSON holding the sort field, the last
 *   document's value for it and its _id. The _id breaks ties, so documents that
 *   share a sort value are neither skipped nor repeated.
 */

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_CURSOR_LENGTH = 4096;
const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;
const SORT_FIELD_PATTERN = /^[A-Za-z_][\w.]*$/;

export interface CursorPaginationOptions {
  /**
   * nextCursor of the previous page. Leave out, or pass null or an empty string,
   * for the first page; a client can therefore start with `?cursor=`.
   */
  cursor?: string | null;
  limit?: number;
  sortField?: string;
  sortOrder?: 'asc' | 'desc';
}

export interface CursorPaginationResult<T> {
  data: T[];
  pagination: {
    nextCursor: string | null;
    prevCursor: string | null;
    hasNext: boolean;
    hasPrev: boolean;
    limit: number;
  };
}

type SortValue = string | number | boolean | Date | null;

interface FieldCursor {
  value: SortValue;
  id: Types.ObjectId;
}

/**
 * Encode an ObjectId as an opaque cursor
 */
export const encodeCursor = (id: Types.ObjectId | string): string =>
  Buffer.from(id.toString()).toString('base64');

/**
 * Decode a cursor produced by encodeCursor. Returns null if it is not valid.
 */
export const decodeCursor = (cursor: string): Types.ObjectId | null => {
  if (!cursor || cursor.length > MAX_CURSOR_LENGTH) {
    return null;
  }

  const decoded = Buffer.from(cursor, 'base64').toString('utf8');
  return OBJECT_ID_PATTERN.test(decoded) ? new Types.ObjectId(decoded) : null;
};

const encodeFieldCursor = (field: string, value: unknown, id: unknown): string => {
  const isDate = value instanceof Date;
  return Buffer.from(
    JSON.stringify({ f: field, d: isDate, v: value ?? null, id: String(id) })
  ).toString('base64url');
};

/**
 * Cursors come from the client, so only scalar values are accepted: an object
 * here would let a caller inject query operators.
 */
const decodeFieldCursor = (cursor: string, field: string): FieldCursor | null => {
  if (cursor.length > MAX_CURSOR_LENGTH) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    > | null;

    if (
      !parsed ||
      parsed.f !== field ||
      typeof parsed.id !== 'string' ||
      !OBJECT_ID_PATTERN.test(parsed.id)
    ) {
      return null;
    }

    const id = new Types.ObjectId(parsed.id);
    const value = parsed.v;

    if (parsed.d === true) {
      const date = typeof value === 'string' ? new Date(value) : null;
      return date && !isNaN(date.getTime()) ? { value: date, id } : null;
    }

    if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
      return { value: value as SortValue, id };
    }

    return null;
  } catch {
    return null;
  }
};

/**
 * Select everything that sorts after the cursor. MongoDB sorts null/missing
 * before every other value, but range operators never match null, so null has to
 * be handled explicitly.
 */
const buildFieldFilter = (
  field: string,
  { value, id }: FieldCursor,
  operator: '$gt' | '$lt'
): Record<string, unknown> => {
  const tie = { [field]: value, _id: { [operator]: id } };

  if (value === null) {
    return operator === '$gt' ? { $or: [{ [field]: { $ne: null } }, tie] } : tie;
  }

  const after: Record<string, unknown>[] = [{ [field]: { [operator]: value } }, tie];
  if (operator === '$lt') {
    after.push({ [field]: null });
  }
  return { $or: after };
};

const buildCursorFilter = <T>(
  model: Model<T>,
  cursor: string,
  field: string,
  operator: '$gt' | '$lt'
): Record<string, unknown> | null => {
  const id = decodeCursor(cursor);

  if (id) {
    // A bare id can only be compared with a field that holds ObjectIds;
    // comparing it with e.g. a date would fail to cast.
    const instance = model.schema?.path(field)?.instance;
    return !instance || instance === 'ObjectId' ? { [field]: { [operator]: id } } : null;
  }

  if (field === '_id') {
    return null;
  }

  const fieldCursor = decodeFieldCursor(cursor, field);
  if (!fieldCursor) {
    return null;
  }

  // Reject a tampered value of the wrong type instead of failing in the query
  if (fieldCursor.value !== null) {
    try {
      model.schema?.path(field)?.cast(fieldCursor.value);
    } catch {
      return null;
    }
  }

  return buildFieldFilter(field, fieldCursor, operator);
};

/**
 * Run a cursor-paginated query. An invalid cursor is ignored and yields the
 * first page.
 *
 * @param model - Mongoose model to query
 * @param baseQuery - Filter applied to every page
 * @param options - Cursor, page size (1-100, default 20) and sorting
 */
export const paginateWithCursor = async <T>(
  model: Model<T>,
  baseQuery: Record<string, unknown>,
  options: CursorPaginationOptions = {}
): Promise<CursorPaginationResult<T>> => {
  const { cursor, sortField = '_id', sortOrder = 'desc' } = options;

  if (!SORT_FIELD_PATTERN.test(sortField)) {
    throw new ValidationError('Invalid sort field');
  }

  const requested = Math.floor(options.limit ?? DEFAULT_LIMIT);
  const limit = Number.isFinite(requested)
    ? Math.min(Math.max(1, requested), MAX_LIMIT)
    : DEFAULT_LIMIT;
  const direction = sortOrder === 'asc' ? 1 : -1;
  const operator = sortOrder === 'asc' ? '$gt' : '$lt';

  const cursorFilter = cursor ? buildCursorFilter(model, cursor, sortField, operator) : null;

  // Combine through $and when a key (typically $or) is used by both filters
  const collides = cursorFilter && Object.keys(cursorFilter).some((key) => key in baseQuery);
  const query = collides
    ? { $and: [baseQuery, cursorFilter] }
    : { ...baseQuery, ...(cursorFilter ?? {}) };

  let find = model.find(query as FilterQuery<T>).sort({ [sortField]: direction });
  if (sortField !== '_id') {
    // Mongoose appends to the existing sort: _id is the tie-breaker
    find = find.sort({ _id: direction });
  }

  // Fetch one extra document to learn whether there is another page
  const documents = (await find.limit(limit + 1).lean()) as unknown as T[];

  const hasNext = documents.length > limit;
  const data = hasNext ? documents.slice(0, limit) : documents;

  let nextCursor: string | null = null;
  if (hasNext) {
    const last = data[data.length - 1] as Record<string, unknown>;
    nextCursor =
      sortField === '_id'
        ? encodeCursor(String(last._id))
        : encodeFieldCursor(
            sortField,
            sortField
              .split('.')
              .reduce<unknown>((value, key) => (value as Record<string, unknown>)?.[key], last),
            last._id
          );
  }

  return {
    data,
    pagination: {
      nextCursor,
      prevCursor: cursorFilter && cursor ? cursor : null,
      hasNext,
      hasPrev: cursorFilter !== null,
      limit,
    },
  };
};

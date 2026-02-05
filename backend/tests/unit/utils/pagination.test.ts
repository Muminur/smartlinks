import { Types } from 'mongoose';
import {
  encodeCursor,
  decodeCursor,
  paginateWithCursor,
  CursorPaginationOptions,
} from '../../../src/utils/pagination';

describe('Pagination Utils', () => {
  describe('encodeCursor', () => {
    it('should encode ObjectId to base64 string', () => {
      const objectId = new Types.ObjectId('507f1f77bcf86cd799439011');
      const encoded = encodeCursor(objectId);

      expect(typeof encoded).toBe('string');
      expect(encoded).toBeTruthy();
      // Verify it's valid base64
      expect(() => Buffer.from(encoded, 'base64')).not.toThrow();
    });

    it('should encode string ObjectId to base64', () => {
      const objectIdString = '507f1f77bcf86cd799439011';
      const encoded = encodeCursor(objectIdString);

      expect(typeof encoded).toBe('string');
      expect(encoded).toBeTruthy();
    });

    it('should produce consistent encoding', () => {
      const objectId = new Types.ObjectId('507f1f77bcf86cd799439011');
      const encoded1 = encodeCursor(objectId);
      const encoded2 = encodeCursor(objectId);

      expect(encoded1).toBe(encoded2);
    });
  });

  describe('decodeCursor', () => {
    it('should decode valid base64 cursor to ObjectId', () => {
      const objectId = new Types.ObjectId('507f1f77bcf86cd799439011');
      const encoded = encodeCursor(objectId);
      const decoded = decodeCursor(encoded);

      expect(decoded).toBeInstanceOf(Types.ObjectId);
      expect(decoded?.toString()).toBe(objectId.toString());
    });

    it('should return null for invalid base64 string', () => {
      const decoded = decodeCursor('not-valid-base64!!!');

      expect(decoded).toBeNull();
    });

    it('should return null for invalid ObjectId format', () => {
      const invalidEncoded = Buffer.from('invalid-object-id').toString('base64');
      const decoded = decodeCursor(invalidEncoded);

      expect(decoded).toBeNull();
    });

    it('should handle empty string', () => {
      const decoded = decodeCursor('');

      expect(decoded).toBeNull();
    });
  });

  describe('cursor encode/decode round-trip', () => {
    it('should successfully round-trip ObjectId', () => {
      const original = new Types.ObjectId();
      const encoded = encodeCursor(original);
      const decoded = decodeCursor(encoded);

      expect(decoded?.toString()).toBe(original.toString());
    });

    it('should handle multiple ObjectIds', () => {
      const ids = [
        new Types.ObjectId(),
        new Types.ObjectId(),
        new Types.ObjectId(),
      ];

      ids.forEach((id) => {
        const encoded = encodeCursor(id);
        const decoded = decodeCursor(encoded);
        expect(decoded?.toString()).toBe(id.toString());
      });
    });
  });

  describe('paginateWithCursor', () => {
    let mockModel: any;

    beforeEach(() => {
      // Create a mock Mongoose model
      mockModel = {
        find: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn(),
      };
    });

    afterEach(() => {
      jest.clearAllMocks();
    });

    it('should paginate with default options', async () => {
      const mockData = [
        { _id: new Types.ObjectId(), name: 'Item 1' },
        { _id: new Types.ObjectId(), name: 'Item 2' },
      ];

      mockModel.lean.mockResolvedValue(mockData);

      const result = await paginateWithCursor(mockModel, {}, {});

      expect(result.data).toEqual(mockData);
      expect(result.pagination.limit).toBe(20); // default limit
      expect(result.pagination.hasNext).toBe(false);
      expect(result.pagination.hasPrev).toBe(false);
      expect(mockModel.find).toHaveBeenCalled();
      expect(mockModel.sort).toHaveBeenCalledWith({ _id: -1 }); // desc by default
    });

    it('should apply custom limit', async () => {
      const mockData = Array.from({ length: 10 }, (_, i) => ({
        _id: new Types.ObjectId(),
        name: `Item ${i}`,
      }));

      mockModel.lean.mockResolvedValue(mockData);

      const options: CursorPaginationOptions = { limit: 10 };
      await paginateWithCursor(mockModel, {}, options);

      expect(mockModel.limit).toHaveBeenCalledWith(11); // limit + 1
    });

    it('should detect next page when more data available', async () => {
      // Return limit + 1 items to indicate more data
      const mockData = Array.from({ length: 21 }, (_, i) => ({
        _id: new Types.ObjectId(),
        name: `Item ${i}`,
      }));

      mockModel.lean.mockResolvedValue(mockData);

      const result = await paginateWithCursor(mockModel, {}, { limit: 20 });

      expect(result.pagination.hasNext).toBe(true);
      expect(result.data).toHaveLength(20); // extra item removed
      expect(result.pagination.nextCursor).toBeTruthy();
    });

    it('should detect no next page when at end', async () => {
      const mockData = Array.from({ length: 5 }, (_, i) => ({
        _id: new Types.ObjectId(),
        name: `Item ${i}`,
      }));

      mockModel.lean.mockResolvedValue(mockData);

      const result = await paginateWithCursor(mockModel, {}, { limit: 20 });

      expect(result.pagination.hasNext).toBe(false);
      expect(result.pagination.nextCursor).toBeNull();
    });

    it('should use cursor for pagination', async () => {
      const cursorId = new Types.ObjectId();
      const cursor = encodeCursor(cursorId);

      mockModel.lean.mockResolvedValue([]);

      await paginateWithCursor(mockModel, {}, { cursor });

      // Should have called find with cursor filter
      expect(mockModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          _id: { $lt: cursorId },
        })
      );
    });

    it('should set hasPrev when cursor is provided', async () => {
      const cursor = encodeCursor(new Types.ObjectId());
      mockModel.lean.mockResolvedValue([]);

      const result = await paginateWithCursor(mockModel, {}, { cursor });

      expect(result.pagination.hasPrev).toBe(true);
      expect(result.pagination.prevCursor).toBe(cursor);
    });

    it('should handle ascending sort order', async () => {
      mockModel.lean.mockResolvedValue([]);

      await paginateWithCursor(mockModel, {}, { sortOrder: 'asc' });

      expect(mockModel.sort).toHaveBeenCalledWith({ _id: 1 });
    });

    it('should handle descending sort order', async () => {
      mockModel.lean.mockResolvedValue([]);

      await paginateWithCursor(mockModel, {}, { sortOrder: 'desc' });

      expect(mockModel.sort).toHaveBeenCalledWith({ _id: -1 });
    });

    it('should use custom sort field', async () => {
      mockModel.lean.mockResolvedValue([]);

      await paginateWithCursor(mockModel, {}, { sortField: 'createdAt' });

      expect(mockModel.sort).toHaveBeenCalledWith({ createdAt: -1 });
    });

    it('should apply base query filters', async () => {
      mockModel.lean.mockResolvedValue([]);

      const baseQuery = { userId: 'user123', status: 'active' };
      await paginateWithCursor(mockModel, baseQuery, {});

      expect(mockModel.find).toHaveBeenCalledWith(
        expect.objectContaining(baseQuery)
      );
    });

    it('should handle empty result set', async () => {
      mockModel.lean.mockResolvedValue([]);

      const result = await paginateWithCursor(mockModel, {}, {});

      expect(result.data).toEqual([]);
      expect(result.pagination.hasNext).toBe(false);
      expect(result.pagination.nextCursor).toBeNull();
    });

    it('should handle single item result', async () => {
      const mockData = [{ _id: new Types.ObjectId(), name: 'Item 1' }];
      mockModel.lean.mockResolvedValue(mockData);

      const result = await paginateWithCursor(mockModel, {}, { limit: 20 });

      expect(result.data).toEqual(mockData);
      expect(result.pagination.hasNext).toBe(false);
    });

    it('should handle exactly-limit results', async () => {
      // Return exactly the limit (no extra item)
      const mockData = Array.from({ length: 20 }, (_, i) => ({
        _id: new Types.ObjectId(),
        name: `Item ${i}`,
      }));

      mockModel.lean.mockResolvedValue(mockData);

      const result = await paginateWithCursor(mockModel, {}, { limit: 20 });

      expect(result.data).toHaveLength(20);
      expect(result.pagination.hasNext).toBe(false);
    });

    it('should use $gt for ascending order with cursor', async () => {
      const cursorId = new Types.ObjectId();
      const cursor = encodeCursor(cursorId);

      mockModel.lean.mockResolvedValue([]);

      await paginateWithCursor(
        mockModel,
        {},
        { cursor, sortOrder: 'asc', sortField: 'createdAt' }
      );

      expect(mockModel.find).toHaveBeenCalledWith(
        expect.objectContaining({
          createdAt: { $gt: cursorId },
        })
      );
    });

    it('should ignore invalid cursor', async () => {
      const invalidCursor = 'invalid-cursor';
      mockModel.lean.mockResolvedValue([]);

      await paginateWithCursor(mockModel, {}, { cursor: invalidCursor });

      // Should not add cursor filter to query
      expect(mockModel.find).toHaveBeenCalledWith({});
    });
  });
});

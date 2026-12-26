import { Request, Response, NextFunction } from 'express';
import Folder, { IFolderDocument } from '../models/folder.model';
import Link from '../models/link.model';
import { ApiResponse } from '../types';
import { AuthRequest } from '../middleware/auth.middleware';
import { NotFoundError, ValidationError } from '../utils/errorHandler';
import { CacheService } from '../services/cache.service';
import { getRequiredParam } from '../utils/requestParams';
import mongoose from 'mongoose';

const isId = (value: unknown): value is string =>
  typeof value === 'string' && mongoose.isValidObjectId(value);

const assertFolderId = (id: unknown, message = 'Invalid folder ID'): void => {
  if (!isId(id)) {
    throw new ValidationError(message);
  }
};

const assertFolderName = (name: unknown): void => {
  if (name !== undefined && typeof name !== 'string') {
    throw new ValidationError('Folder name must be a string');
  }
};

/**
 * Refuses `parent` as the new parent of `folder` when it is the folder itself or one of
 * its subfolders, at any depth: the folder would end up below itself. The IDs compared
 * are those of the stored folders: in a request, one ID can be written in upper or lower case.
 */
const assertNotBelowItself = async (
  folder: IFolderDocument,
  parent: IFolderDocument,
  userId: string
): Promise<void> => {
  const folderId = String(folder._id);
  if (String(parent._id) === folderId) {
    throw new ValidationError('A folder cannot be its own parent');
  }

  // Walk up from the parent. `seen` ends the walk if the stored tree has a loop already.
  const seen = new Set<string>();
  let ancestorId: mongoose.Types.ObjectId | null | undefined = parent.parentId;
  while (ancestorId && !seen.has(String(ancestorId))) {
    if (String(ancestorId) === folderId) {
      throw new ValidationError('A folder cannot be moved into one of its own subfolders');
    }
    seen.add(String(ancestorId));
    const ancestor: IFolderDocument | null = await Folder.findOne({ _id: ancestorId, userId });
    ancestorId = ancestor?.parentId;
  }
};

const MAX_LINKS_PER_PAGE = 100;

/** One or more field names, each optionally prefixed with '-' */
const SORT_PATTERN = /^-?[A-Za-z_]\w*( -?[A-Za-z_]\w*)*$/;

/**
 * Create a new folder
 * POST /api/folders
 */
export const createFolderController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const { name, description, color, icon, parentId } = req.body ?? {};

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertFolderName(name);

    // Check if folder with same name already exists for user
    const existingFolder = await Folder.findOne({ userId, name });
    if (existingFolder) {
      throw new ValidationError('A folder with this name already exists');
    }

    // Validate parentId if provided
    if (parentId) {
      assertFolderId(parentId, 'Invalid parent folder ID');
      const parentFolder = await Folder.findOne({ _id: parentId, userId });
      if (!parentFolder) {
        throw new NotFoundError('Parent folder not found');
      }
    }

    const folder = new Folder({
      name,
      description,
      color,
      icon,
      userId,
      parentId: parentId || null,
    });

    await folder.save();

    const response: ApiResponse = {
      success: true,
      data: { folder },
      message: 'Folder created successfully',
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get all folders for user
 * GET /api/folders
 */
export const getFoldersController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const { includeArchived } = req.query;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    const query: Record<string, unknown> = { userId };
    if (includeArchived !== 'true') {
      query.isArchived = false;
    }

    const folders = await Folder.find(query).sort({ name: 1 });

    // Get link counts for each folder
    const folderIds = folders.map(f => f._id);
    const linkCounts = await Link.aggregate([
      { $match: { folderId: { $in: folderIds } } },
      { $group: { _id: '$folderId', count: { $sum: 1 } } },
    ]);

    const countMap = new Map(linkCounts.map(lc => [String(lc._id), lc.count]));
    const foldersWithCounts = folders.map(folder => ({
      ...folder.toObject(),
      linksCount: countMap.get(String(folder._id)) || 0,
    }));

    const response: ApiResponse = {
      success: true,
      data: { folders: foldersWithCounts },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get single folder by ID
 * GET /api/folders/:id
 */
export const getFolderController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertFolderId(id);

    const folder = await Folder.findOne({ _id: id, userId });
    if (!folder) {
      throw new NotFoundError('Folder not found');
    }

    // Get link count
    const linksCount = await Link.countDocuments({ folderId: folder._id });

    const response: ApiResponse = {
      success: true,
      data: {
        folder: {
          ...folder.toObject(),
          linksCount,
        },
      },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Update folder
 * PUT /api/folders/:id
 */
export const updateFolderController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');
    const { name, description, color, icon, parentId, isArchived } = req.body ?? {};

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertFolderId(id);

    const folder = await Folder.findOne({ _id: id, userId });
    if (!folder) {
      throw new NotFoundError('Folder not found');
    }

    assertFolderName(name);

    // Check for duplicate name if name is being changed
    if (name && name !== folder.name) {
      const existingFolder = await Folder.findOne({ userId, name, _id: { $ne: id } });
      if (existingFolder) {
        throw new ValidationError('A folder with this name already exists');
      }
    }

    // Validate parentId if provided
    if (parentId) {
      if (parentId === id) {
        throw new ValidationError('A folder cannot be its own parent');
      }
      assertFolderId(parentId, 'Invalid parent folder ID');
      const parentFolder = await Folder.findOne({ _id: parentId, userId });
      if (!parentFolder) {
        throw new NotFoundError('Parent folder not found');
      }
      await assertNotBelowItself(folder, parentFolder, userId);
    }

    // Update fields
    if (name !== undefined) folder.name = name;
    if (description !== undefined) folder.description = description;
    if (color !== undefined) folder.color = color;
    if (icon !== undefined) folder.icon = icon;
    if (parentId !== undefined) folder.parentId = parentId || undefined;
    if (isArchived !== undefined) folder.isArchived = isArchived;

    await folder.save();

    const response: ApiResponse = {
      success: true,
      data: { folder },
      message: 'Folder updated successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Delete folder
 * DELETE /api/folders/:id
 */
export const deleteFolderController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');
    const { moveLinksTo } = req.query; // Optional: move links to another folder

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertFolderId(id);

    const folder = await Folder.findOne({ _id: id, userId });
    if (!folder) {
      throw new NotFoundError('Folder not found');
    }

    // Handle links in this folder
    if (moveLinksTo) {
      assertFolderId(moveLinksTo, 'Invalid target folder ID');
      // Move links to another folder
      const targetFolder = await Folder.findOne({ _id: moveLinksTo, userId });
      if (!targetFolder) {
        throw new NotFoundError('Target folder not found');
      }
      // The links would be left pointing at a folder that no longer exists
      if (String(targetFolder._id) === String(folder._id)) {
        throw new ValidationError('Links cannot be moved to the folder that is being deleted');
      }
      await Link.updateMany({ folderId: id }, { folderId: moveLinksTo });
    } else {
      // Remove folder assignment from links (move to uncategorized)
      await Link.updateMany({ folderId: id }, { folderId: null });
    }
    await CacheService.invalidateUserLinksCache(userId);

    // Move child folders to parent or root
    await Folder.updateMany(
      { parentId: id },
      { parentId: folder.parentId || null }
    );

    await folder.deleteOne();

    const response: ApiResponse = {
      success: true,
      message: 'Folder deleted successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get links in folder
 * GET /api/folders/:id/links
 */
export const getFolderLinksController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');
    const { page = '1', limit = '20', sort = '-createdAt' } = req.query;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    assertFolderId(id);

    const folder = await Folder.findOne({ _id: id, userId });
    if (!folder) {
      throw new NotFoundError('Folder not found');
    }

    const pageNum = parseInt(page as string, 10);
    const limitNum = Math.min(parseInt(limit as string, 10), MAX_LINKS_PER_PAGE);
    if (!(pageNum >= 1) || !(limitNum >= 1)) {
      throw new ValidationError('page and limit must be positive numbers');
    }
    if (typeof sort !== 'string' || !SORT_PATTERN.test(sort)) {
      throw new ValidationError('Invalid sort parameter');
    }
    const skip = (pageNum - 1) * limitNum;

    const links = await Link.find({ folderId: id, userId })
      .select('+password') // Serialised as isPasswordProtected only
      .sort(sort)
      .skip(skip)
      .limit(limitNum);

    const total = await Link.countDocuments({ folderId: id, userId });

    const response: ApiResponse = {
      success: true,
      data: {
        links,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total,
          pages: Math.ceil(total / limitNum),
        },
      },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Move links to folder
 * POST /api/folders/:id/links
 */
export const moveLinksToFolderController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');
    const { linkIds } = req.body ?? {};

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    if (!Array.isArray(linkIds) || !linkIds.every(isId)) {
      throw new ValidationError('linkIds must be an array of link IDs');
    }

    // Validate folder (id can be 'null' or 'uncategorized' to remove from folder)
    let folderId: mongoose.Types.ObjectId | null = null;
    if (id !== 'null' && id !== 'uncategorized') {
      assertFolderId(id);
      const folder = await Folder.findOne({ _id: id, userId });
      if (!folder) {
        throw new NotFoundError('Folder not found');
      }
      folderId = folder._id as mongoose.Types.ObjectId;
    }

    // Update links. Those that are there already do not move: they are neither changed
    // nor counted. `$ne: null` leaves out the links without a folder, stored or not.
    const result = await Link.updateMany(
      { _id: { $in: linkIds }, userId, folderId: { $ne: folderId } },
      { folderId }
    );
    await CacheService.invalidateUserLinksCache(userId);

    const response: ApiResponse = {
      success: true,
      data: { modifiedCount: result.modifiedCount },
      message: `${result.modifiedCount} links moved successfully`,
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

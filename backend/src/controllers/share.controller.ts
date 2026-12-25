import { Request, Response, NextFunction } from 'express';
import { isValidObjectId } from 'mongoose';
import LinkShare, { ILinkShareDocument } from '../models/linkShare.model';
import Link, { ILinkDocument } from '../models/link.model';
import User from '../models/user.model';
import { ApiResponse } from '../types';
import { AuthRequest, authenticateToken } from '../middleware/auth.middleware';
import {
  AppError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../utils/errorHandler';
import { config } from '../config/env';
import { isOwnerBanned } from '../utils/linkOwner';
import { getRequiredParam } from '../utils/requestParams';
import { isPasswordProtected, LinkData, validateLink } from './redirect.controller';

const toLinkData = async (link: ILinkDocument): Promise<LinkData> => ({
  ...link.toObject<LinkData>({ transform: false }),
  isOwnerBanned: await isOwnerBanned(link.userId),
});

/**
 * Addressed shares were sent to an email address, so they are open only to an account that
 * has proven to own its address. Anyone can register an account with someone else's.
 */
const hasVerifiedEmail = async (userId: string): Promise<boolean> =>
  !!(await User.exists({ _id: userId, emailVerified: true }));

/**
 * What the recipient of a share may see of a link. A share never bypasses the link's own
 * protection: the destination of a password-protected or blocked link is left out, and
 * visitors have to go through the short URL. `link` must be loaded with its password.
 */
const describeSharedLink = async (
  link: ILinkDocument,
  permission: ILinkShareDocument['permission']
): Promise<Record<string, unknown>> => {
  const linkData = await toLinkData(link);
  const requiresPassword = isPasswordProtected(linkData);
  const isAvailable = !validateLink(linkData);
  return {
    _id: link._id,
    slug: link.slug,
    originalUrl: isAvailable && !requiresPassword ? link.originalUrl : undefined,
    shortUrl: link.shortUrl,
    title: link.title,
    description: link.description,
    clicks: permission === 'analytics' ? link.clicks : undefined,
    createdAt: link.createdAt,
    isAvailable,
    requiresPassword,
  };
};

/** Recipients learn the owner's display name, nothing else. `ownerId` must be populated. */
const describeOwner = (share: ILinkShareDocument): { name?: string } => ({
  name: (share.ownerId as unknown as { name?: string } | null)?.name,
});

/**
 * Only public shares are open to anyone with the token. Any other share admits its owner
 * and the user it is addressed to; without an addressee, just the owner.
 */
const assertMayAccessShare = async (
  req: Request,
  res: Response,
  share: ILinkShareDocument
): Promise<void> => {
  if (share.isPublic) {
    return;
  }

  // The route is open because of public shares, so the caller is identified here
  await new Promise<void>((resolve, reject) => {
    void authenticateToken(req, res, (error?: unknown) => (error ? reject(error) : resolve()));
  });
  const user = (req as AuthRequest).user;

  const isOwner = String(share.ownerId?._id) === user?.id;
  const isAddressee =
    (!!share.sharedWithUserId && share.sharedWithUserId.toString() === user?.id) ||
    (!!share.sharedWithEmail && share.sharedWithEmail === user?.email.toLowerCase());
  if (!isOwner && !isAddressee) {
    throw new ForbiddenError('This link was not shared with you');
  }
  if (!isOwner && !(await hasVerifiedEmail(user.id))) {
    throw new ForbiddenError('Verify your email address to open links shared with you');
  }
};

/**
 * Create a share link
 * POST /api/shares
 */
export const createShareController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const { linkId, sharedWithEmail, permission, expiresAt, isPublic } = req.body ?? {};

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    if (typeof linkId !== 'string' || !isValidObjectId(linkId)) {
      throw new ValidationError('Invalid link ID');
    }
    if (sharedWithEmail && typeof sharedWithEmail !== 'string') {
      throw new ValidationError('sharedWithEmail must be a string');
    }

    // Verify link ownership
    const link = await Link.findOne({ _id: linkId, userId });
    if (!link) {
      throw new NotFoundError('Link not found or you do not have permission to share it');
    }

    // Generate share token
    const shareToken = LinkShare.generateShareToken();

    // Check if shared with user exists
    let sharedWithUserId = null;
    if (sharedWithEmail) {
      const sharedUser = await User.findOne({ email: sharedWithEmail.toLowerCase() });
      if (sharedUser) {
        sharedWithUserId = sharedUser._id;
      }
    }

    // Create share
    const share = new LinkShare({
      linkId,
      ownerId: userId,
      sharedWithEmail: sharedWithEmail ? sharedWithEmail.toLowerCase() : undefined,
      sharedWithUserId,
      shareToken,
      permission: permission || 'view',
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      isPublic: isPublic || false,
    });

    await share.save();

    // Generate share URL
    const shareUrl = `${config.FRONTEND_URL}/shared/${shareToken}`;

    const response: ApiResponse = {
      success: true,
      data: {
        share,
        shareUrl,
      },
      message: 'Share link created successfully',
    };

    res.status(201).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get shares for a link
 * GET /api/shares/link/:linkId
 */
export const getSharesForLinkController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const linkId = getRequiredParam(req, 'linkId');

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    if (!isValidObjectId(linkId)) {
      throw new ValidationError('Invalid link ID');
    }

    // Verify link ownership
    const link = await Link.findOne({ _id: linkId, userId });
    if (!link) {
      throw new NotFoundError('Link not found or you do not have permission');
    }

    const shares = await LinkShare.find({ linkId, isRevoked: false })
      .populate('sharedWithUserId', 'name email avatar')
      .sort({ createdAt: -1 });

    const response: ApiResponse = {
      success: true,
      data: { shares },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get links shared with me
 * GET /api/shares/shared-with-me
 */
export const getSharedWithMeController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const userEmail = authReq.user?.email;

    if (!userId || !userEmail) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    const shares = (await hasVerifiedEmail(userId))
      ? await LinkShare.find({
          $or: [
            { sharedWithUserId: userId },
            { sharedWithEmail: userEmail.toLowerCase() },
          ],
          isRevoked: false,
        })
          .populate({ path: 'linkId', select: '+password' })
          .populate('ownerId', 'name')
          .sort({ createdAt: -1 })
      : [];

    // Filter out expired shares
    const validShares = shares.filter(share => share.isValid());

    const response: ApiResponse = {
      success: true,
      data: {
        shares: await Promise.all(
          validShares.map(async (share) => {
            const link = share.linkId as unknown as ILinkDocument | null;
            return {
              ...share.toObject(),
              ownerId: describeOwner(share),
              linkId: link && (await describeSharedLink(link, share.permission)),
            };
          })
        ),
      },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Access shared link by token
 * GET /api/shares/access/:token
 */
export const accessShareController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const token = getRequiredParam(req, 'token');

    const share = await LinkShare.findByToken(token);
    if (!share) {
      throw new NotFoundError('Share link not found or has been revoked');
    }

    if (!share.isValid()) {
      throw new UnauthorizedError('This share link has expired or been revoked');
    }

    await assertMayAccessShare(req, res, share);

    const link = await Link.findById(share.linkId).select('+password');
    if (!link) {
      throw new NotFoundError('Shared link no longer exists');
    }

    const blocked = validateLink(await toLinkData(link));
    if (blocked) {
      throw new AppError(blocked.message, blocked.statusCode);
    }

    // Increment access count
    await share.incrementAccessCount();

    // Return link data based on permission level
    const responseData: Record<string, unknown> = {
      link: await describeSharedLink(link, share.permission),
      permission: share.permission,
      sharedBy: describeOwner(share),
    };

    const response: ApiResponse = {
      success: true,
      data: responseData,
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Revoke a share
 * DELETE /api/shares/:id
 */
export const revokeShareController = async (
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

    if (!isValidObjectId(id)) {
      throw new ValidationError('Invalid share ID');
    }

    const share = await LinkShare.findOne({ _id: id, ownerId: userId });
    if (!share) {
      throw new NotFoundError('Share not found or you do not have permission');
    }

    share.isRevoked = true;
    await share.save();

    const response: ApiResponse = {
      success: true,
      message: 'Share link revoked successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Update share permissions
 * PUT /api/shares/:id
 */
export const updateShareController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const id = getRequiredParam(req, 'id');
    const { permission, expiresAt } = req.body ?? {};

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    if (!isValidObjectId(id)) {
      throw new ValidationError('Invalid share ID');
    }

    const share = await LinkShare.findOne({ _id: id, ownerId: userId });
    if (!share) {
      throw new NotFoundError('Share not found or you do not have permission');
    }

    if (permission) {
      share.permission = permission;
    }
    if (expiresAt !== undefined) {
      share.expiresAt = expiresAt ? new Date(expiresAt) : undefined;
    }

    await share.save();

    const response: ApiResponse = {
      success: true,
      data: { share },
      message: 'Share updated successfully',
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

import { Request, Response, NextFunction } from 'express';
import Link from '../models/link.model';
import User from '../models/user.model';
import { AuthRequest } from '../middleware/auth.middleware';
import { linkQrQuerySchema } from '../middleware/qr.validation';
import { getEffectivePlan, getUpgradeHint } from '../services/planSeed.service';
import { ApiResponse } from '../types';
import {
  AppError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from '../utils/errorHandler';
import { generateQRCode, generateQRCodeSVG, isQRCodeEnabled } from '../utils/qrGenerator';

type ErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H';

interface QrOptions {
  format: 'png' | 'svg' | 'base64';
  size?: number;
  margin?: number;
  errorCorrectionLevel?: ErrorCorrectionLevel;
}

// Bytes that fit in the largest QR code at each error correction level
const QR_CAPACITY: Record<ErrorCorrectionLevel, number> = { L: 2953, M: 2331, Q: 1663, H: 1273 };

/**
 * QR codes follow the same rules as those created along with a link: the
 * feature must be switched on and be part of the plan the user has right now.
 */
const assertQrAccess = async (req: Request): Promise<string> => {
  const userId = (req as AuthRequest).user?.id;
  if (!userId) {
    throw new UnauthorizedError('User not authenticated');
  }

  if (!isQRCodeEnabled()) {
    const error = new AppError('QR code generation is disabled on this server', 503);
    error.code = 'QR_DISABLED';
    throw error;
  }

  const user = await User.findById(userId).select('plan').lean();
  if (!user) {
    throw new NotFoundError('User not found');
  }

  if (!getEffectivePlan(user).limits.qrCode) {
    const error = new ForbiddenError(
      `QR codes are not available on your plan. ${getUpgradeHint((plan) => plan.qrCode)}`
    );
    error.code = 'QR_NOT_AVAILABLE';
    throw error;
  }

  return userId;
};

const sendQrCode = async (res: Response, url: string, options: QrOptions): Promise<void> => {
  const { format, ...renderOptions } = options;
  const level =
    renderOptions.errorCorrectionLevel ??
    ((process.env.QR_CODE_ERROR_CORRECTION || 'M') as ErrorCorrectionLevel);

  if (Buffer.byteLength(url) > (QR_CAPACITY[level] ?? QR_CAPACITY.H)) {
    throw new ValidationError(`URL is too long for a QR code with error correction level ${level}`);
  }

  if (format === 'svg') {
    res.type('image/svg+xml').send(await generateQRCodeSVG(url));
    return;
  }

  const dataUrl = await generateQRCode(url, renderOptions);

  if (format === 'base64') {
    const response: ApiResponse = { success: true, data: { qrCode: dataUrl } };
    res.status(200).json(response);
    return;
  }

  const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  res.type('image/png').send(png);
};

/**
 * Generate a QR code for a URL
 * POST /api/qr/generate
 */
export const generateQrController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    await assertQrAccess(req);

    const { url, ...options } = req.body as QrOptions & { url: string };
    await sendQrCode(res, url, options);
  } catch (error) {
    next(error);
  }
};

/**
 * Render the QR code of one of the user's links
 * GET /api/qr/links/:id
 */
export const getLinkQrController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const userId = await assertQrAccess(req);

    // Already validated by the route; this applies defaults and conversions
    const options = linkQrQuerySchema.validate(req.query, { stripUnknown: true })
      .value as QrOptions;

    const link = await Link.findOne({ _id: String(req.params.id), userId })
      .select('shortUrl')
      .lean();
    if (!link) {
      throw new NotFoundError('Link not found');
    }

    await sendQrCode(res, link.shortUrl, options);
  } catch (error) {
    next(error);
  }
};

import { Request, Response, NextFunction } from 'express';
import { predictionService } from '../services/prediction.service';
import { ApiResponse } from '../types';
import { AuthRequest } from '../middleware/auth.middleware';
import { NotFoundError } from '../utils/errorHandler';
import { getRequiredParam } from '../utils/requestParams';
import mongoose from 'mongoose';

const isId = (value: unknown): value is string =>
  typeof value === 'string' && mongoose.isValidObjectId(value);

/**
 * Get click prediction for a link
 * GET /api/predictions/:linkId
 */
export const getPredictionController = async (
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

    const prediction = await predictionService.predictClicks(linkId, userId);
    if (!prediction) {
      throw new NotFoundError('Link not found or you do not have permission');
    }

    const response: ApiResponse = {
      success: true,
      data: { prediction },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get predictions for multiple links
 * POST /api/predictions/batch
 */
export const getBatchPredictionsController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    // Express 5 leaves the body undefined when the request has none
    const { linkIds } = req.body ?? {};

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    if (!linkIds || !Array.isArray(linkIds) || linkIds.length === 0) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'linkIds array is required' },
      };
      res.status(400).json(response);
      return;
    }

    // Anything else would reach the database query as it is, operators included
    if (!linkIds.every(isId)) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'linkIds must be an array of link IDs' },
      };
      res.status(400).json(response);
      return;
    }

    // Limit batch size
    const limitedLinkIds = linkIds.slice(0, 20);
    const predictions = await predictionService.predictMultipleLinks(limitedLinkIds, userId);

    const response: ApiResponse = {
      success: true,
      data: {
        predictions: Object.fromEntries(predictions),
      },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get trending links
 * GET /api/predictions/trending
 */
export const getTrendingLinksController = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authReq = req as AuthRequest;
    const userId = authReq.user?.id;
    const { limit = '10' } = req.query;

    if (!userId) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'UNAUTHORIZED', message: 'User not authenticated' },
      };
      res.status(401).json(response);
      return;
    }

    // Not a number would empty the list, and a negative one would cut its end off
    const requestedLimit = parseInt(limit as string, 10);
    if (!(requestedLimit >= 1)) {
      const response: ApiResponse = {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'limit must be a positive number' },
      };
      res.status(400).json(response);
      return;
    }

    const trendingLinks = await predictionService.getTrendingLinks(
      userId,
      Math.min(requestedLimit, 50)
    );

    const response: ApiResponse = {
      success: true,
      data: { trendingLinks },
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

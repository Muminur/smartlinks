import { Request, Response, NextFunction } from 'express';
import { metricsService } from '../services/metrics.service';
import { ApiResponse } from '../types';

/**
 * Get aggregate performance metrics
 * GET /api/metrics
 */
export const getMetricsController = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const response: ApiResponse = {
      success: true,
      data: await metricsService.getMetrics(),
    };

    res.status(200).json(response);
  } catch (error) {
    next(error);
  }
};

/**
 * Get per-route and per-operation latencies
 * GET /api/metrics/details
 */
export const getDetailedMetricsController = (_req: Request, res: Response): void => {
  const response: ApiResponse = {
    success: true,
    data: metricsService.getDetailedMetrics(),
  };

  res.status(200).json(response);
};

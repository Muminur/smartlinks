import { Request, Response } from 'express';
import { metricsService } from '../services/metrics.service';
import { ApiResponse } from '../types';

/**
 * Record a Web Vitals measurement
 * POST /api/vitals
 *
 * Only the metric, its value and rating are kept, as in-memory aggregates. The
 * endpoint is anonymous, so nothing it receives is logged or persisted.
 */
export const recordVitalController = (req: Request, res: Response): void => {
  const { name, value, rating } = req.body;
  metricsService.recordWebVital(name, value, rating);

  res.status(204).end();
};

/**
 * Get aggregated Web Vitals
 * GET /api/vitals
 */
export const getVitalsController = (_req: Request, res: Response): void => {
  const response: ApiResponse = {
    success: true,
    data: { vitals: metricsService.getWebVitals() },
  };

  res.status(200).json(response);
};

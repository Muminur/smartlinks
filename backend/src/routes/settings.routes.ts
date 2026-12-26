import { Router, Request, Response } from 'express';
import { systemSettings } from '../services/systemSettings.service';

const router = Router();

/**
 * @route   GET /api/settings/public
 * @desc    What the interface has to know before anyone signs in: whether the service
 *          is in maintenance, whether accounts can be created, and the announcement
 * @access  Public
 */
router.get('/public', async (_req: Request, res: Response): Promise<void> => {
  const { maintenanceMode, registrationEnabled, announcement } = await systemSettings.get();
  res.status(200).json({
    success: true,
    data: { maintenanceMode, registrationEnabled, announcement },
  });
});

export default router;

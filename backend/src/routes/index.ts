import { Router } from 'express';
import healthRoutes from './healthRoutes';
import authRoutes from './auth.routes';
import linkRoutes from './link.routes';
import analyticsRoutes from './analytics.routes';
import folderRoutes from './folder.routes';
import shareRoutes from './share.routes';
import webhookRoutes from './webhook.routes';
import predictionRoutes from './prediction.routes';
import websocketRoutes from './websocket.routes';
import subscriptionRoutes from './subscription.routes';
import paymentRoutes from './payment.routes';
import adminRoutes from './admin.routes';
import metricsRoutes from './metrics.routes';
import batchRoutes from './batch.routes';
import vitalsRoutes from './vitals.routes';
import qrRoutes from './qr.routes';
import domainRoutes from './domain.routes';
import ticketRoutes from './ticket.routes';

const router = Router();

// Health check routes
router.use('/', healthRoutes);

// Metrics routes
router.use('/metrics', metricsRoutes);

// Authentication routes
router.use('/auth', authRoutes);

// Link management routes
router.use('/links', linkRoutes);

// Analytics routes
router.use('/analytics', analyticsRoutes);

// Batch operations routes
router.use('/batch', batchRoutes);

// Folder management routes
router.use('/folders', folderRoutes);

// Share routes
router.use('/shares', shareRoutes);

// Webhook routes
router.use('/webhooks', webhookRoutes);

// Prediction routes
router.use('/predictions', predictionRoutes);

// WebSocket routes (for monitoring)
router.use('/websocket', websocketRoutes);

// Subscription management routes
router.use('/subscriptions', subscriptionRoutes);

// Payment routes
router.use('/payments', paymentRoutes);

// Admin routes (protected)
router.use('/admin', adminRoutes);

// Web Vitals routes
router.use('/vitals', vitalsRoutes);

// QR code generation routes
router.use('/qr', qrRoutes);

// Domain management routes
router.use('/domains', domainRoutes);

// Support ticket routes
router.use('/tickets', ticketRoutes);

// Future routes will be added here
// router.use('/users', userRoutes);

export default router;

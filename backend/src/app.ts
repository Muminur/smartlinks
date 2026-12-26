import express, { Application, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import { config } from './config/env';
import { morganStream } from './utils/logger';
import { errorHandler, notFound, redactUrl } from './middleware/errorMiddleware';
import {
  apiLimiter,
  parseCorsOrigins,
  parseTrustProxy,
  RATE_LIMIT_HEADERS,
} from './middleware/rateLimiter';
import { metricsMiddleware } from './middleware/metrics.middleware';
import { cdnMiddleware } from './middleware/cdn.middleware';
import { maintenanceGate } from './middleware/maintenance.middleware';
import routes from './routes';
import settingsRoutes from './routes/settings.routes';
import redirectRoutes from './routes/redirect.routes';

const app: Application = express();

// Metrics middleware (must be early in the chain to track all requests)
app.use(metricsMiddleware);

// CDN middleware (set cache headers early)
app.use(cdnMiddleware);

// Security middleware
app.use(helmet());

// CORS configuration
app.use(
  cors({
    origin: parseCorsOrigins(config.CORS_ORIGIN || config.FRONTEND_URL),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    exposedHeaders: RATE_LIMIT_HEADERS,
  })
);

// Body parser middleware
// The largest valid bodies (batches of 100 IDs) are a few KB; nothing uploads files
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));

// Cookie parser middleware
app.use(cookieParser());

// Compression middleware with optimizations
app.use(compression({
  threshold: 1024, // Only compress responses > 1KB
  level: 6, // Balanced compression (1-9)
  filter: (req, res) => {
    // Don't compress if:
    // 1. Client doesn't support compression
    // 2. Response is already compressed
    // 3. Binary content types
    if (req.headers['x-no-compression']) {
      return false;
    }
    const contentType = res.getHeader('Content-Type') as string;
    if (contentType && /^(image|video|audio|application\/octet-stream)/i.test(contentType)) {
      return false;
    }
    return compression.filter(req, res);
  },
}));

// HTTP request logger. Both formats use these tokens; protected links are opened
// as /:slug?pwd=<password>, so URLs must not be logged as they are.
morgan.token('url', (req: Request) => redactUrl(req.originalUrl || req.url));
morgan.token('referrer', (req) => redactUrl(String(req.headers.referer ?? '-')));
if (config.NODE_ENV === 'development') {
  app.use(morgan('dev'));
} else {
  app.use(morgan('combined', { stream: morganStream }));
}

// Trust proxy (required for rate limiting behind reverse proxy)
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

// Apply rate limiting to API routes only
app.use('/api/', apiLimiter);

// While the maintenance_mode setting is on, only signing in, the admin console and
// health checks answer. Short links, which are not under /api, keep redirecting.
app.use('/api', maintenanceGate);

// Settings that are no secret: the announcement, and whether accounts can be created
app.use('/api/settings', settingsRoutes);

// API routes (mounted under /api prefix)
app.use('/api', routes);

// Root endpoint (server info)
app.get('/', (_req: Request, res: Response) => {
  res.status(200).json({
    success: true,
    message: 'Shortlinks API Server',
    version: '1.0.0',
    documentation: '/api/docs',
  });
});

// Redirect routes (mounted at root level for /:slug pattern)
// IMPORTANT: This must come AFTER the root endpoint but BEFORE 404 handler
// Routes: /:slug, /api/links/preview/:slug, /api/redirect/stats
app.use('/', redirectRoutes);

// Handle 404 errors
app.use(notFound);

// Global error handler (must be last)
app.use(errorHandler);

export default app;

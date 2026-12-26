import { createHash } from 'crypto';
import { Request, Response } from 'express';
import Link from '../models/link.model';
import { logger } from '../utils/logger';
import { CacheService } from '../services/cache.service';
import { trackClick, isLegitimateClick } from '../middleware/clickTracking.middleware';
import { isLinkServedOnHost } from '../services/domainHost.service';
import { isOwnerBanned } from '../utils/linkOwner';
import { getStringParam } from '../utils/requestParams';
import { getReferrerUrl, toReferrerUrl } from '../utils/analytics.utils';

// Link data interface for cached/fetched links
export interface LinkData {
  _id?: string;
  userId?: string;
  domain?: string;
  slug: string;
  originalUrl: string;
  shortUrl?: string;
  title?: string;
  description?: string;
  isActive: boolean;
  expiresAt?: Date | string;
  maxClicks?: number;
  clicks: number;
  password?: string; // Hash; only present when loaded from MongoDB
  hasPassword?: boolean; // Only present when loaded from the cache
  metadata?: {
    ogTitle?: string;
    ogDescription?: string;
    ogImage?: string;
  };
  moderation?: { isFlagged?: boolean }; // Only present when loaded from MongoDB
  isFlagged?: boolean; // Only present when loaded from the cache
  isOwnerBanned?: boolean;
}

/**
 * Fields every handler loads before using or caching a link. The cache entry is
 * shared, so a handler that loads less would strip data the others rely on.
 */
const LINK_FIELDS =
  'slug originalUrl shortUrl userId domain title description metadata isActive expiresAt password clicks maxClicks moderation.isFlagged';

/** The cached link, unless the entry does not say whether the owner is banned */
const getCachedLink = async (slug: string): Promise<LinkData | null> => {
  const link = (await CacheService.getCachedLink(slug)) as LinkData | null;
  return link?.isOwnerBanned === undefined ? null : link;
};

export const isPasswordProtected = (link: LinkData): boolean => !!(link.password || link.hasPassword);

const sendLinkNotFound = (
  res: Response,
  message = 'This short link does not exist or has been removed.'
): void => {
  res.status(404).json({ success: false, error: { code: 'LINK_NOT_FOUND', message } });
};

/** Escape text for HTML element content and quoted attribute values */
const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const PASSWORD_CHALLENGES = {
  PASSWORD_REQUIRED: {
    status: 401,
    message: 'This link is password protected. Please provide a password.',
  },
  INCORRECT_PASSWORD: { status: 401, message: 'Incorrect password. Please try again.' },
  TOO_MANY_PASSWORD_ATTEMPTS: {
    status: 429,
    message: 'Too many attempts. Please try again later.',
  },
};

const PAGE_CSS = `
:root { color-scheme: light dark; --bg: #f4f5f7; --card: #fff; --text: #1a1d23; --line: #767b85; --accent: #1d4ed8; --on-accent: #fff; --error: #b91c1c; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #111318; --card: #1c1f26; --text: #eceef2; --line: #8b909b; --accent: #93b4ff; --on-accent: #111318; --error: #fca5a5; }
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { width: 100%; max-width: 384px; min-width: 0; padding: 24px; border-radius: 12px; background: var(--card); }
h1 { margin: 0 0 8px; font-size: 20px; }
p { margin: 0 0 16px; overflow-wrap: anywhere; }
label { display: block; margin-bottom: 4px; font-weight: 600; }
input, button { width: 100%; min-height: 44px; padding: 8px 12px; border-radius: 8px; font: inherit; }
input { border: 1px solid var(--line); background: var(--bg); color: inherit; }
button { margin-top: 16px; border: 0; background: var(--accent); color: var(--on-accent); font-weight: 600; cursor: pointer; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
a { color: var(--accent); }
.error { color: var(--error); }
.error:empty { display: none; }
`;

const PAGE_CSS_HASH = createHash('sha256').update(PAGE_CSS).digest('base64');

// JSON comes first so that clients without a preference, such as curl, get it
export const prefersHtml = (req: Request): boolean => req.accepts?.(['json', 'html']) === 'html';

/**
 * Sends a self-contained page to a visitor. `main` is HTML: escape what goes into it.
 * Its policy replaces the one of the app: nothing loads but its own style.
 */
const sendPage = (
  res: Response,
  status: number,
  { title, main, formAction = "'none'" }: { title: string; main: string; formAction?: string }
): void => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'none'; style-src 'sha256-${PAGE_CSS_HASH}'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.status(status).send(`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${title}</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<main>
${main}
</main>
</body>
</html>`);
};

/** What a visitor is told when no link opens. A dead link says that it is dead, but not why. */
const STATUS_PAGES: Record<number, [title: string, sentence: string]> = {
  400: ['Invalid link', 'This address is not a valid link.'],
  404: ['Link not found', 'This link does not exist.'],
  410: ['Link unavailable', 'This link is no longer available.'],
  429: ['Too many requests', 'Too many requests. Please wait a moment and try again.'],
  500: ['Something went wrong', 'This link could not be opened. Please try again later.'],
};

/** Tells a visitor why no link opened. A status without a page of its own is answered as 500. */
export const sendStatusPage = (res: Response, status: number): void => {
  const known = status in STATUS_PAGES ? status : 500;
  const [title, sentence] = STATUS_PAGES[known];
  // Not from config, whose default is an address on the developer's machine
  const home = httpUrlOrUndefined(process.env.FRONTEND_URL);
  const homeLink = home
    ? `\n<a href="${escapeHtml(home)}" rel="noopener noreferrer">Go to the home page</a>`
    : '';
  sendPage(res, known, { title, main: `<h1>${title}</h1>\n<p>${sentence}</p>${homeLink}` });
};

/**
 * Answers a request for a link that fails: with a page in browsers, with `error` as JSON
 * for everyone else. Headers that are set already, such as Retry-After, are kept.
 */
export const sendLinkError = (
  req: Request,
  res: Response,
  status: number,
  error: { code: string; message: string }
): void => {
  if (prefersHtml(req)) {
    sendStatusPage(res, status);
    return;
  }
  res.status(status).json({ success: false, error });
};

/** Relative address of the link, with the campaign parameters its click is recorded with */
const getFormAction = (req: Request, slug: string): string => {
  const campaign = new URLSearchParams();
  for (const [name, value] of Object.entries(req.query)) {
    if (name.startsWith('utm_') && typeof value === 'string') campaign.set(name, value);
  }
  const query = campaign.toString();
  return `/${encodeURIComponent(slug)}${query && `?${query}`}`;
};

/** Asks for the password: with a form in browsers, with JSON for everyone else */
const sendPasswordChallenge = (
  req: Request,
  res: Response,
  link: LinkData,
  code: keyof typeof PASSWORD_CHALLENGES
): void => {
  const { status, message } = PASSWORD_CHALLENGES[code];
  const isPrompt = code === 'PASSWORD_REQUIRED';

  if (!prefersHtml(req)) {
    res.status(status).json({
      success: false,
      ...(isPrompt && { requiresPassword: true }),
      error: { code, message },
      ...(isPrompt && {
        link: { slug: link.slug, title: link.title, description: link.description },
      }),
    });
    return;
  }

  // The form is sent without a referrer, so it carries the one of this visit
  const referrer = toReferrerUrl(getReferrerUrl(req));
  const referrerField = referrer
    ? `<input type="hidden" name="referrer" value="${escapeHtml(referrer)}">\n`
    : '';

  sendPage(res, isPrompt ? 200 : status, {
    title: 'Password required',
    // Browsers apply form-action to the redirect that answers the form as well, so
    // 'self' alone would keep visitors from every destination on another site
    formAction: "'self' http: https:",
    main: `<h1>This link is password protected</h1>
${link.title ? `<p>${escapeHtml(link.title)}</p>` : ''}
<form method="post" action="${escapeHtml(getFormAction(req, link.slug))}">
${referrerField}<p class="error" id="error" role="alert">${isPrompt ? '' : message}</p>
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="off" aria-describedby="error" required autofocus>
<button type="submit">Open link</button>
</form>`,
  });
};

/**
 * Redirect Controller - High-performance link redirect handler
 * Target: Sub-100ms redirect latency with Redis caching
 *
 * Flow:
 * 1. Check Redis cache (1-2ms)
 * 2. If miss, query MongoDB (10-50ms)
 * 3. Validate link (active, not expired, not max clicks)
 * 4. Cache link in Redis
 * 5. Trigger async click tracking (non-blocking)
 * 6. Perform redirect (301/302)
 */
export const redirectController = async (req: Request, res: Response): Promise<void> => {
  const startTime = Date.now();
  const slug = getStringParam(req, 'slug');
  const isFormPost = req.method === 'POST';
  const sendNotFound = () =>
    prefersHtml(req) ? sendStatusPage(res, 404) : sendLinkNotFound(res);

  try {
    // Validate slug parameter
    if (!slug || slug.length < 3) {
      sendLinkError(req, res, 400, { code: 'INVALID_SLUG', message: 'Invalid link slug' });
      return;
    }

    // Step 1: Check Redis cache first (fastest path - 1-2ms)
    let link = await getCachedLink(slug);
    let cacheHit = false;

    if (link) {
      cacheHit = true;
      logger.debug(`Cache HIT for slug: ${slug} (${Date.now() - startTime}ms)`);
    } else {
      // Step 2: Cache miss - query MongoDB
      const dbStartTime = Date.now();
      const linkDoc = await Link.findOne({ slug })
        .select(LINK_FIELDS)
        .lean();
      const dbDuration = Date.now() - dbStartTime;

      if (dbDuration > 100) {
        logger.warn(`Slow query detected: Link.findOne in redirectController took ${dbDuration}ms`);
      }

      if (!linkDoc) {
        // Link not found - return 404
        const latency = Date.now() - startTime;
        logger.warn(`Link not found: ${slug} (${latency}ms)`);

        sendNotFound();
        return;
      }

      link = {
        ...(linkDoc as unknown as LinkData),
        isOwnerBanned: await isOwnerBanned(linkDoc.userId),
      };
      logger.debug(`DB query for slug: ${slug} (${dbDuration}ms)`);

      // Cache the link for future requests (1 hour TTL)
      await CacheService.setCachedLink(slug, link as unknown as Record<string, unknown>);
    }

    // A custom domain does not reveal that the slug exists elsewhere
    if (!(await isLinkServedOnHost(req.hostname, link))) {
      logger.warn(`Link not served on ${req.hostname}: ${slug}`);
      sendNotFound();
      return;
    }

    // Step 3: Validate link is accessible
    const validationError = validateLink(link);
    if (validationError) {
      const latency = Date.now() - startTime;
      logger.warn(`Link validation failed: ${slug} - ${validationError.message} (${latency}ms)`);

      sendLinkError(req, res, validationError.statusCode, {
        code: validationError.code,
        message: validationError.message,
      });
      return;
    }

    // Step 4: Handle password-protected links
    const isProtected = isPasswordProtected(link);
    if (isProtected) {
      res.setHeader('Cache-Control', 'no-store');

      const password: unknown = isFormPost ? (req.body?.password ?? '') : req.query.pwd || undefined;

      if (password === undefined) {
        logger.debug(`Password required for link: ${slug} (${Date.now() - startTime}ms)`);
        sendPasswordChallenge(req, res, link, 'PASSWORD_REQUIRED');
        return;
      }

      if (res.locals?.passwordRetryAfter) {
        logger.warn(`Too many password attempts for link: ${slug}`);
        res.setHeader('Retry-After', String(res.locals.passwordRetryAfter));
        sendPasswordChallenge(req, res, link, 'TOO_MANY_PASSWORD_ATTEMPTS');
        return;
      }

      // Verify password (need to fetch full document with password field)
      const pwdStartTime = Date.now();
      const linkWithPassword = await Link.findOne({ slug }).select('+password');
      const pwdDuration = Date.now() - pwdStartTime;
      if (pwdDuration > 100) {
        logger.warn(`Slow query detected: Link.findOne (password) in redirectController took ${pwdDuration}ms`);
      }

      if (!linkWithPassword) {
        // The cached link was deleted in the meantime
        sendNotFound();
        return;
      }

      // A repeated field arrives as an array: treat anything but a string as wrong
      const isPasswordCorrect =
        typeof password === 'string' && (await linkWithPassword.comparePassword(password));
      if (!isPasswordCorrect) {
        logger.warn(`Incorrect password for link: ${slug} (${Date.now() - startTime}ms)`);
        sendPasswordChallenge(req, res, link, 'INCORRECT_PASSWORD');
        return;
      }
    }

    // Step 5: Validate click legitimacy (fraud prevention)
    const isLegitimate = await isLegitimateClick(req, slug);

    if (isLegitimate) {
      // Step 6: Track click asynchronously (non-blocking)
      // Use setImmediate to defer execution without blocking redirect
      setImmediate(() => {
        const linkId = '_id' in link && link._id ? link._id.toString() : '';
        const userId = 'userId' in link && link.userId ? link.userId.toString() : '';
        trackClick(req, linkId, userId, slug);
      });
    } else {
      logger.warn(`Suspicious click blocked for link: ${slug}`);
    }

    // Step 7: Perform redirect (301 = permanent, 302 = temporary)
    // Use 302 for tracking purposes (allows re-tracking on repeated visits)
    // A browser may remember a 301, and would then no longer ask for the password
    const isTemporary = isProtected || isFormPost || link.expiresAt;
    const redirectType = isTemporary ? 302 : 301;
    const latency = Date.now() - startTime;

    logger.info(`Redirecting ${slug} (${latency}ms, cache: ${cacheHit})`);

    // Set headers for better SEO and security
    res.setHeader(
      'Cache-Control',
      isProtected || isFormPost ? 'no-store' : 'no-cache, no-store, must-revalidate'
    );
    res.setHeader('X-Redirect-Latency', `${latency}ms`);

    // Perform the redirect
    res.redirect(redirectType, link.originalUrl);
  } catch (error: unknown) {
    const latency = Date.now() - startTime;
    logger.error(`Error in redirectController for slug ${slug} (${latency}ms):`, error);

    // Don't expose internal errors to users
    sendLinkError(req, res, 500, {
      code: 'INTERNAL_ERROR',
      message: 'An error occurred while processing your request. Please try again.',
    });
  }
};

/**
 * Link Preview Controller - Returns link metadata without redirecting
 * Used for showing preview cards, QR codes, or link details
 */
export const linkPreviewController = async (req: Request, res: Response): Promise<void> => {
  const startTime = Date.now();
  const slug = getStringParam(req, 'slug');

  try {
    // Validate slug
    if (!slug || slug.length < 3) {
      res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_SLUG',
          message: 'Invalid link slug',
        },
      });
      return;
    }

    // Check cache first
    let link = await getCachedLink(slug);

    if (!link) {
      // Query database
      const dbStartTime = Date.now();
      const linkDoc = await Link.findOne({ slug })
        .select(`${LINK_FIELDS} qrCode createdAt`)
        .lean();
      const dbDuration = Date.now() - dbStartTime;
      if (dbDuration > 100) {
        logger.warn(`Slow query detected: Link.findOne in linkPreviewController took ${dbDuration}ms`);
      }

      if (!linkDoc) {
        sendLinkNotFound(res, 'Link not found');
        return;
      }

      link = {
        ...(linkDoc as unknown as LinkData),
        isOwnerBanned: await isOwnerBanned(linkDoc.userId),
      };
      await CacheService.setCachedLink(slug, link as unknown as Record<string, unknown>);
    }

    if (!(await isLinkServedOnHost(req.hostname, link))) {
      sendLinkNotFound(res, 'Link not found');
      return;
    }

    const latency = Date.now() - startTime;

    const validationError = validateLink(link);
    if (validationError) {
      res.status(validationError.statusCode).json({
        success: false,
        error: {
          code: validationError.code,
          message: validationError.message,
        },
      });
      return;
    }

    const requiresPassword = isPasswordProtected(link);
    const { qrCode, createdAt } = link as LinkData & { qrCode?: string; createdAt?: Date };

    // Return link metadata. The destination, and the metadata scraped from it, stay
    // hidden while a password is required.
    res.status(200).json({
      success: true,
      data: {
        slug: link.slug,
        shortUrl: link.shortUrl,
        originalUrl: requiresPassword ? undefined : link.originalUrl,
        title: link.title,
        description: link.description,
        metadata: requiresPassword ? undefined : link.metadata,
        qrCode,
        clicks: link.clicks,
        createdAt,
        expiresAt: link.expiresAt,
        isActive: link.isActive,
        requiresPassword,
      },
      meta: {
        latency: `${latency}ms`,
      },
    });
  } catch (error: unknown) {
    const latency = Date.now() - startTime;
    logger.error(`Error in linkPreviewController for slug ${slug} (${latency}ms):`, error);

    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to fetch link preview',
      },
    });
  }
};

/**
 * Get redirect statistics (for monitoring/debugging)
 */
export const getRedirectStats = async (_req: Request, res: Response): Promise<void> => {
  try {
    const cacheStats = await CacheService.getCacheStats();
    const hotLinks = await CacheService.getHotLinks(10);

    res.status(200).json({
      success: true,
      data: {
        cache: cacheStats,
        hotLinks,
        uptime: process.uptime(),
      },
    });
  } catch (error: unknown) {
    logger.error('Error getting redirect stats:', error);

    res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Failed to fetch redirect statistics',
      },
    });
  }
};

/**
 * Validate link accessibility
 * Checks if link is not flagged by moderation, active, not expired, and hasn't reached max clicks
 * @param link - Link document
 * @returns Error object if invalid, null if valid
 */
export const validateLink = (link: LinkData): { statusCode: number; code: string; message: string } | null => {
  // Check if link was flagged by a moderator
  if (link.isFlagged || link.moderation?.isFlagged) {
    return {
      statusCode: 410,
      code: 'LINK_FLAGGED',
      message: 'This link has been disabled because it violates our terms of service.',
    };
  }

  // Check if link is expired. Comes before the active check because expired links are
  // switched off some time after they expire (see LinkService.releaseExpiredLinks).
  if (link.expiresAt && new Date() > new Date(link.expiresAt)) {
    return {
      statusCode: 410,
      code: 'LINK_EXPIRED',
      message: 'This link has expired and is no longer accessible.',
    };
  }

  // Check if link is active. Links of a banned user are answered no differently.
  if (!link.isActive || link.isOwnerBanned) {
    return {
      statusCode: 410,
      code: 'LINK_INACTIVE',
      message: 'This link has been deactivated by the owner.',
    };
  }

  // Check if max clicks reached
  if (link.maxClicks && link.clicks >= link.maxClicks) {
    return {
      statusCode: 410,
      code: 'MAX_CLICKS_REACHED',
      message: 'This link has reached its maximum click limit.',
    };
  }

  return null;
};

/** Returns the URL if it is http(s), otherwise undefined */
const httpUrlOrUndefined = (value?: string): string | undefined => {
  try {
    const { protocol } = new URL(value ?? '');
    return protocol === 'http:' || protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Serve crawler-friendly HTML page for bots
 * Provides Open Graph meta tags for social media sharing
 */
export const serveBotPage = async (req: Request, res: Response): Promise<void> => {
  const slug = getStringParam(req, 'slug');

  try {
    if (!slug) {
      res.status(400).send('Invalid link slug');
      return;
    }

    let link = await getCachedLink(slug);

    if (!link) {
      const dbStartTime = Date.now();
      const linkDoc = await Link.findOne({ slug })
        .select(LINK_FIELDS)
        .lean();
      const dbDuration = Date.now() - dbStartTime;
      if (dbDuration > 100) {
        logger.warn(`Slow query detected: Link.findOne in serveBotPage took ${dbDuration}ms`);
      }

      if (!linkDoc) {
        res.status(404).send('Link not found');
        return;
      }
      link = {
        ...(linkDoc as unknown as LinkData),
        isOwnerBanned: await isOwnerBanned(linkDoc.userId),
      };
    }

    if (!(await isLinkServedOnHost(req.hostname, link))) {
      res.status(404).send('Link not found');
      return;
    }

    // The User-Agent is trivially spoofed, so crawlers get the same checks as visitors
    const validationError = validateLink(link);
    if (validationError) {
      res.status(validationError.statusCode).send(validationError.message);
      return;
    }

    // A protected link reveals neither its destination nor the metadata scraped from it
    const isProtected = isPasswordProtected(link);
    const metadata = isProtected ? undefined : link.metadata;
    const destination = isProtected ? undefined : httpUrlOrUndefined(link.originalUrl);

    const rawTitle = link.title || destination || (isProtected ? 'Password protected link' : 'Shortened link');
    const title = escapeHtml(rawTitle);
    const ogTitle = escapeHtml(metadata?.ogTitle || rawTitle);
    const ogDescription = escapeHtml(metadata?.ogDescription || link.description || 'Shortened link');
    const ogImage = escapeHtml(httpUrlOrUndefined(metadata?.ogImage) || '');
    const shortUrl = escapeHtml(httpUrlOrUndefined(link.shortUrl) || '');
    const target = escapeHtml(destination || '');

    // Generate HTML with Open Graph meta tags. Every value interpolated below is
    // escaped above, and URLs are http(s) or empty.
    const html = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>

  <!-- Open Graph meta tags for social sharing -->
  <meta property="og:title" content="${ogTitle}">
  <meta property="og:description" content="${ogDescription}">
  ${ogImage ? `<meta property="og:image" content="${ogImage}">` : ''}
  <meta property="og:url" content="${shortUrl}">
  <meta property="og:type" content="website">

  <!-- Twitter Card meta tags -->
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${ogTitle}">
  <meta name="twitter:description" content="${ogDescription}">
  ${ogImage ? `<meta name="twitter:image" content="${ogImage}">` : ''}
${target ? `
  <!-- Canonical URL -->
  <meta name="canonical" content="${target}">

  <!-- Redirect after 1 second -->
  <meta http-equiv="refresh" content="1;url=${target}">
` : ''}</head>
<body>
${target ? `  <h1>Redirecting...</h1>
  <p>You will be redirected to <a href="${target}">${target}</a> in a moment.</p>` : `  <h1>${title}</h1>`}
</body>
</html>
    `;

    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  } catch (error) {
    logger.error('Error serving bot page:', error);
    res.status(500).send('Internal Server Error');
  }
};

export default {
  redirectController,
  linkPreviewController,
  getRedirectStats,
  serveBotPage,
};

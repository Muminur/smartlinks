'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { api } from '@/lib/axios';
import { API_ENDPOINTS, PLANS, formatPlanLimit } from '@/lib/constants';
import { useIsRegistrationOpen } from '@/stores/site-settings-store';
import { useReducedMotion } from '@/lib/accessibility';
import {
  LinkIcon,
  QrCodeIcon,
  ClipboardDocumentCheckIcon,
  ArrowRightIcon,
} from '@heroicons/react/24/outline';
import { ShortLinkQRCode } from './ShortLinkQRCode';

interface ShortenedLinkData {
  slug: string;
  originalUrl: string;
  shortUrl: string;
}

const freePlan = PLANS.FREE.features;

/** Shown under the form in place of figures about usage, which this page cannot know */
const freePlanFacts = [
  { value: formatPlanLimit(freePlan.maxLinks), label: 'Active links' },
  { value: formatPlanLimit(freePlan.maxClicksPerMonth), label: 'Tracked clicks per month' },
  { value: `${freePlan.analyticsHistoryDays} days`, label: 'Analytics history' },
];

export function Hero() {
  const prefersReducedMotion = useReducedMotion();
  const registrationOpen = useIsRegistrationOpen();
  const [url, setUrl] = useState('');
  const [customSlug, setCustomSlug] = useState('');
  const [shortenedLink, setShortenedLink] = useState<ShortenedLinkData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [showQR, setShowQR] = useState(false);
  const urlId = useId();
  const slugId = useId();
  const qrPanelId = useId();
  const factsId = useId();

  const handleShorten = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setShortenedLink(null);

    // Validate and normalize URL
    let normalizedUrl = url.trim();
    if (!normalizedUrl) {
      setError('Please enter a URL.');
      setLoading(false);
      return;
    }
    if (normalizedUrl && !normalizedUrl.match(/^https?:\/\//i)) {
      // Reject non-http(s) schemes (javascript:, data:, ftp:, etc.)
      if (normalizedUrl.match(/^[a-z][a-z0-9+.-]*:/i)) {
        setError('Only http and https URLs are supported.');
        setLoading(false);
        return;
      }
      normalizedUrl = `https://${normalizedUrl}`;
    }

    try {
      const response = await api.post(API_ENDPOINTS.LINKS.PUBLIC_CREATE, {
        originalUrl: normalizedUrl,
        customSlug: customSlug || undefined,
      });

      const data = response.data.data.link;

      setShortenedLink({
        slug: data.slug,
        originalUrl: data.originalUrl,
        shortUrl: data.shortUrl,
      });
    } catch (err: unknown) {
      // ApiError from axios interceptor is a plain object, not an Error instance
      const errorObj = err as { message?: string; code?: string; status?: number };
      const errorMessage = errorObj?.message || 'Failed to shorten URL. Please try again.';
      setError(errorMessage);
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async () => {
    if (shortenedLink) {
      await navigator.clipboard.writeText(shortenedLink.shortUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <section className="relative min-h-[90vh] overflow-clip">
      {/* Animated Background Pattern */}
      <div className="absolute inset-0 -z-10" aria-hidden="true">
        {/* Grid pattern */}
        <div className="absolute inset-0 bg-[linear-gradient(rgba(249,115,22,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(249,115,22,0.03)_1px,transparent_1px)] bg-[size:60px_60px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_0%,black_70%,transparent_110%)]" />

        {/* Gradient orbs */}
        <motion.div
          className="absolute -left-40 -top-40 h-96 w-96 rounded-full bg-gradient-to-br from-orange-500/20 to-amber-500/10 blur-3xl"
          animate={prefersReducedMotion ? {} : {
            x: [0, 50, 0],
            y: [0, 30, 0],
          }}
          transition={{
            duration: 10,
            repeat: Infinity,
            ease: 'easeInOut',
          }}
        />
        <motion.div
          className="absolute -right-40 top-1/3 h-80 w-80 rounded-full bg-gradient-to-bl from-orange-400/15 to-red-500/10 blur-3xl"
          animate={prefersReducedMotion ? {} : {
            x: [0, -30, 0],
            y: [0, 50, 0],
          }}
          transition={{
            duration: 12,
            repeat: Infinity,
            ease: 'easeInOut',
          }}
        />
        <motion.div
          className="absolute bottom-0 left-1/3 h-64 w-64 rounded-full bg-gradient-to-tr from-amber-500/10 to-yellow-500/5 blur-3xl"
          animate={prefersReducedMotion ? {} : {
            x: [0, 40, 0],
            y: [0, -20, 0],
          }}
          transition={{
            duration: 8,
            repeat: Infinity,
            ease: 'easeInOut',
          }}
        />
      </div>

      <div className="mx-auto max-w-7xl px-4 py-20 sm:px-6 lg:px-8">
        <div className="text-center">
          {/* Main Headline */}
          <motion.div
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6 }}
          >
            <h1 className="mb-6 text-5xl font-extrabold tracking-tight text-foreground sm:text-6xl lg:text-7xl xl:text-8xl">
              Shorten.{' '}
              <span className="relative inline-block">
                <span className="relative z-10 bg-gradient-to-r from-orange-500 via-orange-400 to-amber-500 bg-clip-text text-transparent">
                  Share.
                </span>
                <motion.span
                  className="absolute -bottom-2 left-0 h-3 w-full bg-gradient-to-r from-orange-500/30 to-amber-500/30 blur-sm"
                  initial={{ scaleX: 0 }}
                  animate={{ scaleX: 1 }}
                  transition={{ duration: 0.8, delay: 0.3 }}
                />
              </span>{' '}
              <span className="bg-gradient-to-r from-orange-600 to-amber-500 bg-clip-text text-transparent">
                Scale.
              </span>
            </h1>
          </motion.div>

          {/* Subheadline */}
          <motion.p
            className="mx-auto mb-12 max-w-3xl text-lg text-muted-foreground sm:text-xl lg:text-2xl"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.2 }}
          >
            Turn long URLs into short links with{' '}
            <span className="font-semibold text-foreground">click analytics</span>,{' '}
            <span className="font-semibold text-foreground">QR codes</span>, and{' '}
            <span className="font-semibold text-foreground">custom domains</span>.
          </motion.p>

          {/* URL Shortener Form */}
          <motion.div
            className="mx-auto max-w-4xl"
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.3 }}
          >
            <form
              onSubmit={handleShorten}
              className="relative rounded-2xl border border-border/50 bg-card/80 p-4 shadow-2xl shadow-orange-500/5 backdrop-blur-sm sm:p-6"
            >
              {/* Glow effect */}
              <div className="absolute -inset-0.5 -z-10 rounded-2xl bg-gradient-to-r from-orange-500/20 via-transparent to-amber-500/20 opacity-0 blur transition-opacity duration-500 group-hover:opacity-100" />

              <div className="flex flex-col gap-3 sm:flex-row sm:gap-4">
                <div className="relative flex-1">
                  <label htmlFor={urlId} className="sr-only">
                    Long URL
                  </label>
                  <input
                    id={urlId}
                    type="text"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    placeholder="Paste your long URL here..."
                    required
                    className="w-full rounded-xl border border-border bg-background px-5 py-4 text-lg text-foreground placeholder-muted-foreground transition-all focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="group relative overflow-hidden rounded-xl bg-gradient-to-r from-orange-500 to-orange-600 px-8 py-4 text-lg font-bold text-white shadow-lg shadow-orange-500/25 transition-all hover:shadow-xl hover:shadow-orange-500/30 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="relative z-10 flex items-center justify-center gap-2">
                    {loading ? (
                      <>
                        <svg className="h-5 w-5 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                        </svg>
                        Shortening...
                      </>
                    ) : (
                      <>
                        Shorten URL
                        <ArrowRightIcon className="h-5 w-5 transition-transform group-hover:translate-x-1" aria-hidden="true" />
                      </>
                    )}
                  </span>
                  <div className="absolute inset-0 -z-10 bg-gradient-to-r from-orange-600 to-amber-500 opacity-0 transition-opacity group-hover:opacity-100" />
                </button>
              </div>

              {/* Advanced Options */}
              <details className="group mt-4">
                <summary className="cursor-pointer text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
                  <span className="inline-flex items-center gap-1">
                    Advanced Options
                    <svg className="h-4 w-4 transition-transform group-open:rotate-180" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                  </span>
                </summary>
                <div className="mt-4">
                  <label htmlFor={slugId} className="sr-only">
                    Custom slug (optional)
                  </label>
                  <input
                    id={slugId}
                    type="text"
                    value={customSlug}
                    onChange={(e) => setCustomSlug(e.target.value)}
                    placeholder="Custom slug (optional) e.g., my-link"
                    className="w-full rounded-lg border border-border bg-background px-4 py-3 text-foreground placeholder-muted-foreground transition-all focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                </div>
              </details>

              {/* Error Message */}
              {error && (
                <motion.div
                  role="alert"
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="mt-4 rounded-lg bg-destructive/10 p-4 text-sm text-destructive"
                >
                  {error}
                </motion.div>
              )}
            </form>

            {/* Shortened URL Display */}
            {shortenedLink && (
              <motion.div
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                className="mt-6 rounded-xl border border-border bg-card p-6 shadow-lg"
              >
                <p className="mb-3 text-sm font-medium text-muted-foreground">
                  Your shortened link is ready:
                </p>
                <div className="mb-4 flex items-center gap-3 rounded-lg bg-accent/50 p-4">
                  <LinkIcon className="h-5 w-5 flex-shrink-0 text-primary" aria-hidden="true" />
                  <a
                    href={shortenedLink.shortUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-w-0 flex-1 truncate text-lg font-semibold text-primary hover:underline"
                  >
                    {shortenedLink.shortUrl}
                  </a>
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="flex items-center gap-2 rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium text-foreground transition-all hover:border-primary/50 hover:bg-accent"
                  >
                    <ClipboardDocumentCheckIcon className="h-4 w-4" aria-hidden="true" />
                    {copied ? 'Copied!' : 'Copy Link'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowQR(!showQR)}
                    aria-expanded={showQR}
                    aria-controls={showQR ? qrPanelId : undefined}
                    className="flex items-center gap-2 rounded-lg border border-border bg-background px-4 py-2 text-sm font-medium text-foreground transition-all hover:border-primary/50 hover:bg-accent"
                  >
                    <QrCodeIcon className="h-4 w-4" aria-hidden="true" />
                    {showQR ? 'Hide QR Code' : 'Show QR Code'}
                  </button>
                  {registrationOpen && (
                    <Link
                      href="/register"
                      className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-all hover:bg-primary/90"
                    >
                      Create a free account
                      <ArrowRightIcon className="h-4 w-4" aria-hidden="true" />
                    </Link>
                  )}
                </div>

                {showQR && (
                  <motion.div
                    id={qrPanelId}
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    className="mt-4 flex justify-center"
                  >
                    <ShortLinkQRCode url={shortenedLink.shortUrl} slug={shortenedLink.slug} />
                  </motion.div>
                )}

                <p className="mt-4 text-left text-sm text-muted-foreground">
                  A link made without an account cannot be edited later and has no analytics.
                  {registrationOpen &&
                    ' With a free account, every link you create gets click analytics.'}
                </p>
              </motion.div>
            )}
          </motion.div>

          {/* What the Free plan includes */}
          <motion.div
            className="mx-auto mt-16 max-w-4xl"
            initial={{ opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.5 }}
          >
            <p
              id={factsId}
              className="mb-6 text-sm font-semibold uppercase tracking-wide text-muted-foreground"
            >
              The Free plan includes
            </p>
            <ul aria-labelledby={factsId} className="grid grid-cols-3 gap-4 sm:gap-8">
              {freePlanFacts.map((fact) => (
                <li key={fact.label} className="text-center">
                  <div className="text-2xl font-bold text-foreground sm:text-4xl lg:text-5xl">
                    {fact.value}
                  </div>
                  <div className="mt-1 text-sm text-muted-foreground sm:text-base">
                    {fact.label}
                  </div>
                </li>
              ))}
            </ul>
          </motion.div>
        </div>
      </div>
    </section>
  );
}

'use client';

import { useId } from 'react';
import { motion } from 'framer-motion';
import Link from 'next/link';
import { CheckIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { PLANS, PLAN_ORDER, formatPlanLimit } from '@/lib/constants';
import { useIsRegistrationOpen } from '@/stores/site-settings-store';

type PlanFeatures = (typeof PLANS)[keyof typeof PLANS]['features'];

interface PlanRow {
  key: string;
  included: boolean;
  /** The figure of the row, shown in bold before the text */
  amount?: string;
  text: string;
  /** Read out before the text, where only the icon tells the row apart */
  hiddenPrefix?: string;
}

/** A feature that a plan either has or lacks */
const featureRow = (key: string, included: boolean, text: string): PlanRow => ({
  key,
  included,
  text,
  hiddenPrefix: included ? undefined : 'Not included: ',
});

function customDomainsRow(count: number): PlanRow {
  if (count === 0) return { key: 'domains', included: false, text: 'No custom domains' };
  return {
    key: 'domains',
    included: true,
    amount: formatPlanLimit(count),
    text: count === 1 ? 'custom domain' : 'custom domains',
  };
}

/** What a plan includes, in the order the cards list it */
function planRows(features: PlanFeatures): PlanRow[] {
  return [
    { key: 'links', included: true, amount: formatPlanLimit(features.maxLinks), text: 'active links' },
    {
      key: 'clicks',
      included: true,
      amount: formatPlanLimit(features.maxClicksPerMonth),
      text: 'tracked clicks per month',
    },
    customDomainsRow(features.customDomains),
    {
      key: 'history',
      included: true,
      amount: `${features.analyticsHistoryDays} days`,
      text: 'of analytics history',
    },
    featureRow('qr', features.qrCodes, 'QR codes'),
    featureRow(
      'slugs',
      features.customSlug && features.linkExpiration,
      'Custom slugs and link expiry'
    ),
    featureRow('passwords', features.passwordProtection, 'Password-protected links'),
  ];
}

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.1,
    },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 20 },
  visible: {
    opacity: 1,
    y: 0,
    transition: {
      duration: 0.5,
    },
  },
};

export function Pricing() {
  const headingId = useId();
  const registrationOpen = useIsRegistrationOpen();

  return (
    <section id="pricing" aria-labelledby={headingId} className="relative py-24 bg-muted/30">
      {/* Background pattern */}
      <div className="absolute inset-0 -z-10" aria-hidden="true">
        <div className="absolute inset-0 bg-[linear-gradient(rgba(249,115,22,0.02)_1px,transparent_1px),linear-gradient(90deg,rgba(249,115,22,0.02)_1px,transparent_1px)] bg-[size:40px_40px]" />
      </div>

      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <motion.div
          className="mx-auto max-w-3xl text-center"
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.6 }}
        >
          <span className="mb-4 inline-block rounded-full bg-primary/10 px-4 py-1.5 text-sm font-semibold text-primary">
            Pricing
          </span>
          <h2
            id={headingId}
            className="mb-6 text-4xl font-bold tracking-tight text-foreground sm:text-5xl"
          >
            Simple,{' '}
            <span className="bg-gradient-to-r from-orange-500 to-amber-500 bg-clip-text text-transparent">
              transparent
            </span>{' '}
            pricing
          </h2>
          <p className="text-lg text-muted-foreground">
            Every account starts on the Free plan, with no credit card. Move to a paid plan from
            your dashboard when you need more, and cancel it whenever you like.
          </p>
          {!registrationOpen && (
            <p className="mt-4 font-medium text-foreground">
              Registration is closed at the moment. If you have an account, sign in to change
              your plan.
            </p>
          )}
        </motion.div>

        {/* Pricing Grid */}
        <motion.ul
          className="mt-16 grid gap-8 sm:grid-cols-2 lg:grid-cols-4"
          variants={containerVariants}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: '-100px' }}
        >
          {PLAN_ORDER.map((key) => {
            const plan = PLANS[key];
            const isPro = plan.id === 'pro';

            return (
              <motion.li
                key={key}
                variants={itemVariants}
                className={`relative flex flex-col rounded-2xl border-2 bg-card p-6 transition-all duration-300 xl:p-8 ${
                  isPro
                    ? 'border-primary shadow-xl shadow-orange-500/10 scale-[1.02] lg:scale-105'
                    : 'border-border hover:border-primary/30 hover:shadow-lg'
                }`}
              >
                {isPro && (
                  <div className="absolute -top-4 left-1/2 -translate-x-1/2">
                    <motion.span
                      className="inline-flex items-center rounded-full bg-gradient-to-r from-orange-500 to-amber-500 px-4 py-1.5 text-sm font-bold text-white shadow-lg shadow-orange-500/25"
                      animate={{
                        boxShadow: [
                          '0 10px 25px -5px rgba(249, 115, 22, 0.25)',
                          '0 10px 35px -5px rgba(249, 115, 22, 0.4)',
                          '0 10px 25px -5px rgba(249, 115, 22, 0.25)',
                        ],
                      }}
                      transition={{
                        duration: 2,
                        repeat: Infinity,
                        ease: 'easeInOut',
                      }}
                    >
                      Recommended
                    </motion.span>
                  </div>
                )}

                {/* Plan Header */}
                <h3 className="mb-2 text-2xl font-bold text-foreground">{plan.name}</h3>
                <p className="mb-6 flex items-baseline gap-1">
                  <span className="text-5xl font-extrabold text-foreground">${plan.price}</span>
                  <span className="text-muted-foreground">/month</span>
                </p>

                {/* What the plan includes */}
                <ul aria-label={`${plan.name} plan`} className="mb-8 flex-1 space-y-4">
                  {planRows(plan.features).map((row) => {
                    const { included, amount, text, hiddenPrefix } = row;
                    const Icon = included ? CheckIcon : XMarkIcon;
                    return (
                      <li key={row.key} className="flex items-start gap-3">
                        <Icon
                          aria-hidden="true"
                          className={`mt-0.5 h-5 w-5 flex-shrink-0 ${
                            included ? 'text-success' : 'text-muted-foreground/50'
                          }`}
                        />
                        <span
                          className={`text-sm ${
                            included ? 'text-muted-foreground' : 'text-muted-foreground/70'
                          }`}
                        >
                          {hiddenPrefix && <span className="sr-only">{hiddenPrefix}</span>}
                          {amount && (
                            <>
                              <strong className="text-foreground">{amount}</strong>{' '}
                            </>
                          )}
                          {text}
                        </span>
                      </li>
                    );
                  })}
                </ul>

                {/* CTA Button */}
                <Link
                  href={registrationOpen ? '/register' : '/login'}
                  className={`block w-full rounded-xl px-6 py-4 text-center font-bold transition-all duration-300 ${
                    isPro
                      ? 'bg-gradient-to-r from-orange-500 to-orange-600 text-white shadow-lg shadow-orange-500/25 hover:shadow-xl hover:shadow-orange-500/30'
                      : 'border-2 border-border text-foreground hover:border-primary/50 hover:bg-accent'
                  }`}
                >
                  {!registrationOpen
                    ? 'Sign in'
                    : plan.price === 0
                      ? 'Get Started Free'
                      : 'Get Started'}
                </Link>
              </motion.li>
            );
          })}
        </motion.ul>

        {/* How the click limit works */}
        <motion.p
          className="mx-auto mt-12 max-w-3xl text-center text-sm text-muted-foreground"
          initial={{ opacity: 0 }}
          whileInView={{ opacity: 1 }}
          viewport={{ once: true }}
          transition={{ delay: 0.5 }}
        >
          Tracked clicks are counted across all of your links. When a month&apos;s clicks are used
          up, your existing links keep redirecting, but new links cannot be created until the
          monthly count starts again or you move to a larger plan.
        </motion.p>
      </div>
    </section>
  );
}

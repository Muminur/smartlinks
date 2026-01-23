'use client';

import { motion } from 'framer-motion';
import Link from 'next/link';
import { CheckIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { PLANS } from '@/lib/constants';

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
  const planOrder = ['FREE', 'PRO', 'BUSINESS', 'ENTERPRISE'] as const;

  return (
    <section id="pricing" className="relative py-24 bg-muted/30">
      {/* Background pattern */}
      <div className="absolute inset-0 -z-10">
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
          <h2 className="mb-6 text-4xl font-bold tracking-tight text-foreground sm:text-5xl">
            Simple,{' '}
            <span className="bg-gradient-to-r from-orange-500 to-amber-500 bg-clip-text text-transparent">
              transparent
            </span>{' '}
            pricing
          </h2>
          <p className="text-lg text-muted-foreground">
            Choose the perfect plan for your needs. Upgrade, downgrade, or cancel anytime with no hidden fees.
          </p>
        </motion.div>

        {/* Pricing Grid */}
        <motion.div
          className="mt-16 grid gap-8 lg:grid-cols-4"
          variants={containerVariants}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: '-100px' }}
        >
          {planOrder.map((key) => {
            const plan = PLANS[key];
            const isPro = plan.id === 'pro';

            return (
              <motion.div
                key={key}
                variants={itemVariants}
                className={`relative rounded-2xl border-2 bg-card p-8 transition-all duration-300 ${
                  isPro
                    ? 'border-primary shadow-xl shadow-orange-500/10 scale-[1.02] lg:scale-105'
                    : 'border-border hover:border-primary/30 hover:shadow-lg'
                }`}
              >
                {/* Popular Badge */}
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
                      Most Popular
                    </motion.span>
                  </div>
                )}

                {/* Plan Header */}
                <div className="mb-6">
                  <h3 className="mb-2 text-2xl font-bold text-foreground">
                    {plan.name}
                  </h3>
                  <div className="flex items-baseline gap-1">
                    <span className="text-5xl font-extrabold text-foreground">
                      ${plan.price}
                    </span>
                    <span className="text-muted-foreground">/month</span>
                  </div>
                </div>

                {/* Features List */}
                <ul className="mb-8 space-y-4">
                  <li className="flex items-start gap-3">
                    <CheckIcon className="h-5 w-5 flex-shrink-0 text-success mt-0.5" />
                    <span className="text-sm text-muted-foreground">
                      <strong className="text-foreground">
                        {plan.features.maxLinks === -1 ? 'Unlimited' : plan.features.maxLinks.toLocaleString()}
                      </strong>{' '}
                      links
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <CheckIcon className="h-5 w-5 flex-shrink-0 text-success mt-0.5" />
                    <span className="text-sm text-muted-foreground">
                      <strong className="text-foreground">
                        {plan.features.maxClicksPerLink === -1 ? 'Unlimited' : plan.features.maxClicksPerLink.toLocaleString()}
                      </strong>{' '}
                      clicks per link
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    {plan.features.customSlug ? (
                      <CheckIcon className="h-5 w-5 flex-shrink-0 text-success mt-0.5" />
                    ) : (
                      <XMarkIcon className="h-5 w-5 flex-shrink-0 text-muted-foreground/50 mt-0.5" />
                    )}
                    <span className={`text-sm ${plan.features.customSlug ? 'text-muted-foreground' : 'text-muted-foreground/50'}`}>
                      Custom slugs
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    {plan.features.customDomain ? (
                      <CheckIcon className="h-5 w-5 flex-shrink-0 text-success mt-0.5" />
                    ) : (
                      <XMarkIcon className="h-5 w-5 flex-shrink-0 text-muted-foreground/50 mt-0.5" />
                    )}
                    <span className={`text-sm ${plan.features.customDomain ? 'text-muted-foreground' : 'text-muted-foreground/50'}`}>
                      Custom domain
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <CheckIcon className="h-5 w-5 flex-shrink-0 text-success mt-0.5" />
                    <span className="text-sm text-muted-foreground">
                      <strong className="text-foreground capitalize">{plan.features.analytics}</strong>{' '}
                      analytics
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    {plan.features.apiAccess ? (
                      <CheckIcon className="h-5 w-5 flex-shrink-0 text-success mt-0.5" />
                    ) : (
                      <XMarkIcon className="h-5 w-5 flex-shrink-0 text-muted-foreground/50 mt-0.5" />
                    )}
                    <span className={`text-sm ${plan.features.apiAccess ? 'text-muted-foreground' : 'text-muted-foreground/50'}`}>
                      API access
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <CheckIcon className="h-5 w-5 flex-shrink-0 text-success mt-0.5" />
                    <span className="text-sm text-muted-foreground">
                      <strong className="text-foreground">
                        {plan.features.teamMembers === -1 ? 'Unlimited' : plan.features.teamMembers}
                      </strong>{' '}
                      team {plan.features.teamMembers === 1 ? 'member' : 'members'}
                    </span>
                  </li>
                </ul>

                {/* CTA Button */}
                <Link
                  href="/register"
                  className={`block w-full rounded-xl px-6 py-4 text-center font-bold transition-all duration-300 ${
                    isPro
                      ? 'bg-gradient-to-r from-orange-500 to-orange-600 text-white shadow-lg shadow-orange-500/25 hover:shadow-xl hover:shadow-orange-500/30'
                      : 'border-2 border-border text-foreground hover:border-primary/50 hover:bg-accent'
                  }`}
                >
                  {plan.price === 0 ? 'Get Started Free' : 'Start Free Trial'}
                </Link>
              </motion.div>
            );
          })}
        </motion.div>

        {/* Money-back guarantee */}
        <motion.p
          className="mt-12 text-center text-sm text-muted-foreground"
          initial={{ opacity: 0 }}
          whileInView={{ opacity: 1 }}
          viewport={{ once: true }}
          transition={{ delay: 0.5 }}
        >
          All paid plans include a 14-day free trial. No credit card required.
        </motion.p>
      </div>
    </section>
  );
}

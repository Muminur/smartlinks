'use client';

import { useId } from 'react';
import { motion } from 'framer-motion';
import { ChartBarIcon, CheckIcon, LinkIcon, QrCodeIcon } from '@heroicons/react/24/outline';

interface Step {
  icon: typeof LinkIcon;
  title: string;
  text: string;
}

const steps: Step[] = [
  {
    icon: LinkIcon,
    title: 'Paste a long URL',
    text: 'Use the box at the top of this page, or the dashboard once you have an account. Choose the slug yourself or let us generate one.',
  },
  {
    icon: QrCodeIcon,
    title: 'Share the link or its QR code',
    text: 'Copy the short link, or download its QR code as a PNG. Opening either one redirects to your original address.',
  },
  {
    icon: ChartBarIcon,
    title: 'See who clicks',
    text: 'With an account you can see when each click happened, its country and city, its device and browser, and the site it came from.',
  },
];

/** Features that no plan restricts, the Free plan included */
const everyPlan = [
  'Custom slugs',
  'QR codes',
  'Link expiry by date or clicks',
  'Click analytics',
  'CSV and JSON export',
  'CSV import',
];

const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: {
      staggerChildren: 0.15,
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

export function HowItWorks() {
  const everyPlanId = useId();

  return (
    <section className="relative py-24">
      {/* Background decoration */}
      <div className="absolute inset-0 -z-10 overflow-hidden" aria-hidden="true">
        <div className="absolute right-0 top-1/4 h-[400px] w-[400px] rounded-full bg-gradient-to-l from-orange-500/5 to-transparent blur-3xl" />
        <div className="absolute left-0 bottom-1/4 h-[300px] w-[300px] rounded-full bg-gradient-to-r from-amber-500/5 to-transparent blur-3xl" />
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
            Three steps
          </span>
          <h2 className="mb-6 text-4xl font-bold tracking-tight text-foreground sm:text-5xl">
            How it{' '}
            <span className="bg-gradient-to-r from-orange-500 to-amber-500 bg-clip-text text-transparent">
              works
            </span>
          </h2>
          <p className="text-lg text-muted-foreground">
            From a long address to a short link that you can share, scan and measure.
          </p>
        </motion.div>

        {/* Steps */}
        <motion.ol
          aria-label="Steps"
          className="mx-auto mt-16 grid max-w-2xl gap-8 lg:max-w-none lg:grid-cols-3"
          variants={containerVariants}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: '-100px' }}
        >
          {steps.map((step, index) => (
            <motion.li
              key={step.title}
              variants={itemVariants}
              className="group relative rounded-2xl border border-border bg-card p-8 transition-all duration-300 hover:-translate-y-1 hover:border-primary/30 hover:shadow-lg hover:shadow-orange-500/5"
            >
              {/* Step number */}
              <div
                aria-hidden="true"
                className="absolute -top-4 left-6 flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-orange-500 to-amber-500 text-sm font-bold text-white shadow-lg shadow-orange-500/25"
              >
                {index + 1}
              </div>

              <div className="mb-5 mt-2 inline-flex h-14 w-14 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500/10 to-amber-500/10 transition-all duration-300 group-hover:from-orange-500/20 group-hover:to-amber-500/20">
                <step.icon aria-hidden="true" className="h-7 w-7 text-primary" />
              </div>

              <h3 className="mb-3 text-xl font-bold text-foreground">{step.title}</h3>
              <p className="text-muted-foreground leading-relaxed">{step.text}</p>

              {/* Hover gradient */}
              <div className="absolute inset-0 -z-10 rounded-2xl bg-gradient-to-br from-orange-500/5 via-transparent to-amber-500/5 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
            </motion.li>
          ))}
        </motion.ol>

        {/* Included in every plan */}
        <motion.div
          className="mt-20"
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ delay: 0.3 }}
        >
          <p
            id={everyPlanId}
            className="mb-8 text-center text-sm font-medium uppercase tracking-wide text-muted-foreground"
          >
            Included in every plan
          </p>
          <ul
            aria-labelledby={everyPlanId}
            className="flex flex-wrap items-center justify-center gap-x-4 gap-y-3"
          >
            {everyPlan.map((feature) => (
              <li
                key={feature}
                className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 text-sm font-medium text-foreground"
              >
                <CheckIcon aria-hidden="true" className="h-4 w-4 text-success" />
                {feature}
              </li>
            ))}
          </ul>
        </motion.div>
      </div>
    </section>
  );
}

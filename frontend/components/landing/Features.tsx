'use client';

import { motion } from 'framer-motion';
import {
  BoltIcon,
  ChartBarIcon,
  ShieldCheckIcon,
  GlobeAltIcon,
  QrCodeIcon,
  LinkIcon,
} from '@heroicons/react/24/outline';
import { PLANS, formatPlanLimit } from '@/lib/constants';

interface Feature {
  icon: typeof BoltIcon;
  title: string;
  description: string;
}

const pro = PLANS.PRO.features;
const business = PLANS.BUSINESS.features;

const features: Feature[] = [
  {
    icon: BoltIcon,
    title: 'No Sign-up Needed',
    description: 'Paste a long URL at the top of this page and get a short link and its QR code at once. An account is only needed to manage links and see their clicks.',
  },
  {
    icon: ChartBarIcon,
    title: 'Click Analytics',
    description: 'See clicks over time, countries and cities, devices, browsers and referrers, for one link or the whole account. Watch clicks arrive live and export them as CSV or JSON.',
  },
  {
    icon: ShieldCheckIcon,
    title: 'Link Controls',
    description: 'Give any link an expiry date or a maximum number of clicks, and switch it off and on whenever you like. Paid plans can also put a password on a link.',
  },
  {
    icon: GlobeAltIcon,
    title: 'Custom Domains',
    description: `Connect your own domain and verify it with a DNS record or a file on its web server. Pro includes ${formatPlanLimit(pro.customDomains)} domain, Business ${formatPlanLimit(business.customDomains)}, and Enterprise has no limit.`,
  },
  {
    icon: QrCodeIcon,
    title: 'QR Codes',
    description: 'Every short link has a QR code, on every plan. Download it as a PNG; in the dashboard you can also choose its size and colours.',
  },
  {
    icon: LinkIcon,
    title: 'Link Management',
    description: 'Custom slugs, titles and tags, search and filters, bulk delete, and CSV import and export keep a large collection of links in order.',
  },
];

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

export function Features() {
  return (
    <section className="relative py-24">
      {/* Background decoration */}
      <div className="absolute inset-0 -z-10 overflow-hidden" aria-hidden="true">
        <div className="absolute left-1/2 top-0 h-[500px] w-[500px] -translate-x-1/2 rounded-full bg-gradient-to-b from-orange-500/5 to-transparent blur-3xl" />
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
            Features
          </span>
          <h2 className="mb-6 text-4xl font-bold tracking-tight text-foreground sm:text-5xl">
            Everything you need to{' '}
            <span className="bg-gradient-to-r from-orange-500 to-amber-500 bg-clip-text text-transparent">
              manage your links
            </span>
          </h2>
          <p className="text-lg text-muted-foreground">
            Create short links, share them as QR codes, and see where their clicks come from.
          </p>
        </motion.div>

        {/* Features Grid */}
        <motion.div
          className="mx-auto mt-16 grid max-w-6xl gap-8 sm:grid-cols-2 lg:grid-cols-3"
          variants={containerVariants}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: '-100px' }}
        >
          {features.map((feature, index) => (
            <motion.div
              key={index}
              variants={itemVariants}
              className="group relative rounded-2xl border border-border bg-card p-8 transition-all duration-300 hover:-translate-y-1 hover:border-primary/30 hover:shadow-lg hover:shadow-orange-500/5"
            >
              {/* Icon */}
              <div className="mb-5 inline-flex h-14 w-14 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500/10 to-amber-500/10 transition-all duration-300 group-hover:from-orange-500/20 group-hover:to-amber-500/20">
                <feature.icon
                  aria-hidden="true"
                  className="h-7 w-7 text-primary transition-transform duration-300 group-hover:scale-110"
                />
              </div>

              {/* Content */}
              <h3 className="mb-3 text-xl font-bold text-foreground">
                {feature.title}
              </h3>
              <p className="text-muted-foreground leading-relaxed">
                {feature.description}
              </p>

              {/* Hover gradient */}
              <div className="absolute inset-0 -z-10 rounded-2xl bg-gradient-to-br from-orange-500/5 via-transparent to-amber-500/5 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
            </motion.div>
          ))}
        </motion.div>
      </div>
    </section>
  );
}

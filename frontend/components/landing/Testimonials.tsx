'use client';

import { motion } from 'framer-motion';
import { StarIcon } from '@heroicons/react/24/solid';

interface Testimonial {
  name: string;
  role: string;
  company: string;
  avatar: string;
  rating: number;
  text: string;
}

const testimonials: Testimonial[] = [
  {
    name: 'Sarah Johnson',
    role: 'Marketing Director',
    company: 'TechCorp Inc.',
    avatar: 'SJ',
    rating: 5,
    text: 'ShortLinks has transformed how we track our marketing campaigns. The analytics are incredibly detailed and the real-time dashboards have become essential for our team.',
  },
  {
    name: 'Michael Chen',
    role: 'Social Media Manager',
    company: 'Digital Agency',
    avatar: 'MC',
    rating: 5,
    text: 'The custom domain feature is a game-changer. Our branded links have increased click-through rates by 40%! The best investment we made this year.',
  },
  {
    name: 'Emily Rodriguez',
    role: 'E-commerce Owner',
    company: 'FashionHub',
    avatar: 'ER',
    rating: 5,
    text: 'Best link shortener I have used. The QR code feature is perfect for our offline marketing materials and the analytics help us understand customer behavior.',
  },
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

export function Testimonials() {
  return (
    <section className="relative py-24">
      {/* Background decoration */}
      <div className="absolute inset-0 -z-10 overflow-hidden">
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
            Testimonials
          </span>
          <h2 className="mb-6 text-4xl font-bold tracking-tight text-foreground sm:text-5xl">
            Trusted by{' '}
            <span className="bg-gradient-to-r from-orange-500 to-amber-500 bg-clip-text text-transparent">
              50,000+
            </span>{' '}
            users
          </h2>
          <p className="text-lg text-muted-foreground">
            See what marketers, creators, and businesses are saying about ShortLinks.
          </p>
        </motion.div>

        {/* Testimonials Grid */}
        <motion.div
          className="mt-16 grid gap-8 md:grid-cols-2 lg:grid-cols-3"
          variants={containerVariants}
          initial="hidden"
          whileInView="visible"
          viewport={{ once: true, margin: '-100px' }}
        >
          {testimonials.map((testimonial, index) => (
            <motion.div
              key={index}
              variants={itemVariants}
              className="group relative rounded-2xl border border-border bg-card p-8 transition-all duration-300 hover:-translate-y-1 hover:border-primary/30 hover:shadow-lg hover:shadow-orange-500/5"
            >
              {/* Quote mark */}
              <div className="absolute -top-4 left-6 text-6xl font-serif text-primary/20">
                &ldquo;
              </div>

              {/* Rating */}
              <div className="mb-4 flex gap-1">
                {[...Array(testimonial.rating)].map((_, i) => (
                  <StarIcon key={i} className="h-5 w-5 text-amber-400" />
                ))}
              </div>

              {/* Quote */}
              <p className="mb-6 text-muted-foreground leading-relaxed">
                {testimonial.text}
              </p>

              {/* Author */}
              <div className="flex items-center gap-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-gradient-to-br from-orange-500 to-amber-500 font-bold text-white">
                  {testimonial.avatar}
                </div>
                <div>
                  <div className="font-semibold text-foreground">
                    {testimonial.name}
                  </div>
                  <div className="text-sm text-muted-foreground">
                    {testimonial.role} at{' '}
                    <span className="text-primary">{testimonial.company}</span>
                  </div>
                </div>
              </div>

              {/* Hover gradient */}
              <div className="absolute inset-0 -z-10 rounded-2xl bg-gradient-to-br from-orange-500/5 via-transparent to-amber-500/5 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
            </motion.div>
          ))}
        </motion.div>

        {/* Social Proof Logos */}
        <motion.div
          className="mt-20"
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ delay: 0.3 }}
        >
          <p className="mb-8 text-center text-sm font-medium text-muted-foreground">
            TRUSTED BY TEAMS AT
          </p>
          <div className="flex flex-wrap items-center justify-center gap-x-12 gap-y-6">
            {['TechCorp', 'StartupXYZ', 'MediaPro', 'GrowthCo', 'FashionHub'].map((company) => (
              <div
                key={company}
                className="text-xl font-bold text-muted-foreground/50 transition-colors hover:text-muted-foreground"
              >
                {company}
              </div>
            ))}
          </div>
        </motion.div>
      </div>
    </section>
  );
}

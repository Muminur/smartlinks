'use client';

import { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDownIcon } from '@heroicons/react/24/outline';

interface FAQItem {
  question: string;
  answer: string;
}

const faqs: FAQItem[] = [
  {
    question: 'What is ShortLinks?',
    answer: 'ShortLinks is a powerful URL shortening service that helps you create, track, and manage short links. With advanced analytics, custom domains, and QR codes, it is perfect for marketers, businesses, and content creators who want to understand and optimize their link performance.',
  },
  {
    question: 'How does link shortening work?',
    answer: 'Simply paste your long URL into our shortener, and we will create a short, memorable link for you. You can customize the slug, add password protection, set expiration dates, and track all clicks in real-time. When someone clicks your short link, they are instantly redirected to the original destination.',
  },
  {
    question: 'Is there a free plan?',
    answer: 'Yes! Our free plan includes 50 links with 1,000 clicks per link, custom slugs, basic analytics, and QR codes. It is perfect for personal use or trying out the service before upgrading to a paid plan.',
  },
  {
    question: 'Can I use my own domain?',
    answer: 'Absolutely! Pro, Business, and Enterprise plans include custom domain support. You can use your own domain to create branded short links that build trust with your audience and increase click-through rates by up to 40%.',
  },
  {
    question: 'What analytics do you provide?',
    answer: 'We track comprehensive analytics including total clicks, unique visitors, geographic location, device types, operating systems, browsers, referrer sources, and time-based trends. Pro+ plans get advanced analytics with custom reports and CSV/JSON exports.',
  },
  {
    question: 'How secure are my links?',
    answer: 'Very secure! We use enterprise-grade security, SSL encryption, DDoS protection, and optional password protection for links. All data is encrypted at rest and in transit, and we never share your information with third parties.',
  },
  {
    question: 'Can I edit or delete links?',
    answer: 'Yes! You have full control over your links. Edit the destination URL, update settings, add UTM parameters, or delete links anytime from your dashboard. Changes take effect immediately.',
  },
  {
    question: 'Do you offer an API?',
    answer: 'Yes! Pro and higher plans include API access with comprehensive documentation. Integrate link shortening directly into your applications and workflows with our RESTful API.',
  },
  {
    question: 'What happens if I exceed my plan limits?',
    answer: 'We will notify you when you are approaching your limits. You can upgrade anytime to a higher plan. Your existing links will continue to work and redirect properly, but you may need to upgrade to create new ones.',
  },
  {
    question: 'Can I cancel anytime?',
    answer: 'Yes! There are no long-term contracts. You can upgrade, downgrade, or cancel your subscription anytime from your account settings. Your links will remain active even after cancellation.',
  },
];

export function FAQ() {
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  return (
    <section className="relative py-24 bg-muted/30">
      {/* Background pattern */}
      <div className="absolute inset-0 -z-10">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,rgba(249,115,22,0.03)_0%,transparent_70%)]" />
      </div>

      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <motion.div
          className="mb-16 text-center"
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.6 }}
        >
          <span className="mb-4 inline-block rounded-full bg-primary/10 px-4 py-1.5 text-sm font-semibold text-primary">
            FAQ
          </span>
          <h2 className="mb-6 text-4xl font-bold tracking-tight text-foreground sm:text-5xl">
            Frequently asked{' '}
            <span className="bg-gradient-to-r from-orange-500 to-amber-500 bg-clip-text text-transparent">
              questions
            </span>
          </h2>
          <p className="text-lg text-muted-foreground">
            Everything you need to know about ShortLinks. Cannot find what you are looking for?{' '}
            <a href="/contact" className="font-medium text-primary hover:underline">
              Contact support
            </a>
            .
          </p>
        </motion.div>

        {/* FAQ List */}
        <motion.div
          className="space-y-4"
          initial={{ opacity: 0 }}
          whileInView={{ opacity: 1 }}
          viewport={{ once: true }}
          transition={{ duration: 0.6, delay: 0.2 }}
        >
          {faqs.map((faq, index) => (
            <div
              key={index}
              className={`overflow-hidden rounded-xl border transition-all duration-300 ${
                openIndex === index
                  ? 'border-primary/50 bg-card shadow-lg shadow-orange-500/5'
                  : 'border-border bg-card hover:border-primary/30'
              }`}
            >
              <button
                onClick={() => setOpenIndex(openIndex === index ? null : index)}
                className="flex w-full items-center justify-between px-6 py-5 text-left"
                aria-expanded={openIndex === index}
              >
                <span className="pr-4 font-semibold text-foreground">
                  {faq.question}
                </span>
                <ChevronDownIcon
                  className={`h-5 w-5 flex-shrink-0 text-muted-foreground transition-transform duration-300 ${
                    openIndex === index ? 'rotate-180 text-primary' : ''
                  }`}
                />
              </button>

              <AnimatePresence initial={false}>
                {openIndex === index && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.3, ease: 'easeInOut' }}
                  >
                    <div className="border-t border-border px-6 py-5">
                      <p className="text-muted-foreground leading-relaxed">
                        {faq.answer}
                      </p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ))}
        </motion.div>
      </div>
    </section>
  );
}

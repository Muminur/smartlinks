'use client';

import { useId, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronDownIcon } from '@heroicons/react/24/outline';
import { PLANS, formatPlanLimit } from '@/lib/constants';

interface FAQItem {
  question: string;
  answer: string;
}

const free = PLANS.FREE.features;
const pro = PLANS.PRO.features;
const business = PLANS.BUSINESS.features;
const enterprise = PLANS.ENTERPRISE.features;

// Every figure comes from PLANS, so the answers cannot drift from the pricing cards
const faqs: FAQItem[] = [
  {
    question: 'What is ShortLinks?',
    answer:
      'ShortLinks is a URL shortener. It turns a long address into a short link, gives every link a QR code, and records the clicks so that you can see when and where they came from. Paid plans add password-protected links and custom domains.',
  },
  {
    question: 'How does link shortening work?',
    answer:
      'Paste a long URL into the box at the top of this page to get a short link straight away, with or without an account. You can choose the slug yourself or let us generate one. With an account you can also give a link a title and description, an expiry date, a maximum number of clicks and, on paid plans, a password. Opening the short link redirects to the original address.',
  },
  {
    question: 'Is there a free plan?',
    answer: `Yes. The Free plan costs nothing, needs no credit card and has no time limit. It includes ${formatPlanLimit(free.maxLinks)} active links, ${formatPlanLimit(free.maxClicksPerMonth)} tracked clicks per month across all of your links, custom slugs, link expiry, QR codes and ${free.analyticsHistoryDays} days of analytics history. It does not include password-protected links or custom domains.`,
  },
  {
    question: 'Can I use my own domain?',
    answer: `Yes, on paid plans. Pro includes ${formatPlanLimit(pro.customDomains)} custom domain, Business ${formatPlanLimit(business.customDomains)}, and Enterprise has no limit. You add a domain in the dashboard and prove that it is yours with a DNS record or a file on its web server.`,
  },
  {
    question: 'What analytics do you provide?',
    answer: `For one link or for all of your links together: clicks and unique visitors over time, countries, regions and cities, device types, browsers and operating systems, referrers, and the busiest hours and weekdays. A live view shows clicks as they arrive, and clicks can be exported as CSV or JSON. How far back you can look depends on the plan: ${free.analyticsHistoryDays} days on Free, ${pro.analyticsHistoryDays} on Pro, ${business.analyticsHistoryDays} on Business and ${enterprise.analyticsHistoryDays} on Enterprise.`,
  },
  {
    question: 'How are my links protected?',
    answer:
      'On paid plans you can put a password on a link. Visitors must enter it before they are redirected, the password is stored only as a hash, and repeated wrong attempts are blocked for a while. On every plan a link can be given an expiry date or a maximum number of clicks, and you can switch it off at any time. Short links can only point to http and https addresses.',
  },
  {
    question: 'Can I edit or delete links?',
    answer:
      'Yes. In the dashboard you can change the title and description of a link, add tags, set or remove its expiry date and maximum number of clicks, switch it off and on again, or delete it. The destination and the slug are fixed once a link is created; to change either, create a new link.',
  },
  {
    question: 'Do short links come with QR codes?',
    answer:
      'Yes, on every plan. On this page, shorten a link and choose Show QR Code to see its code and download it as a PNG. In the dashboard you can also choose the size and colours of the code before you download it.',
  },
  {
    question: 'What happens if I reach a plan limit?',
    answer:
      'Your dashboard shows how much of each limit you have used and warns you when one is nearly used up. At the limit for active links, new links cannot be created until you delete or switch off others, or move to a larger plan. At the monthly click limit, new links cannot be created until the monthly count starts again or you move to a larger plan. In both cases your existing links keep redirecting.',
  },
  {
    question: 'Can I cancel anytime?',
    answer:
      'Yes. You can cancel a paid plan on the Subscription page of your dashboard. You keep the plan until the end of the period you have paid for; after that the account moves to the Free plan. Your existing links keep working, and the Free limits apply when you create new ones.',
  },
];

export function FAQ() {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const id = useId();

  return (
    <section className="relative py-24 bg-muted/30">
      {/* Background pattern */}
      <div className="absolute inset-0 -z-10" aria-hidden="true">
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
            Everything you need to know about ShortLinks.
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
          {faqs.map((faq, index) => {
            const isOpen = openIndex === index;
            const questionId = `${id}-question-${index}`;
            const answerId = `${id}-answer-${index}`;

            return (
              <div
                key={faq.question}
                className={`overflow-hidden rounded-xl border transition-all duration-300 ${
                  isOpen
                    ? 'border-primary/50 bg-card shadow-lg shadow-orange-500/5'
                    : 'border-border bg-card hover:border-primary/30'
                }`}
              >
                <h3>
                  {/* The answer is in the page only while it is open, so only then is it named */}
                  <button
                    type="button"
                    id={questionId}
                    onClick={() => setOpenIndex(isOpen ? null : index)}
                    className="flex w-full items-center justify-between px-6 py-5 text-left"
                    aria-expanded={isOpen}
                    aria-controls={isOpen ? answerId : undefined}
                  >
                    <span className="pr-4 font-semibold text-foreground">{faq.question}</span>
                    <ChevronDownIcon
                      aria-hidden="true"
                      className={`h-5 w-5 flex-shrink-0 text-muted-foreground transition-transform duration-300 ${
                        isOpen ? 'rotate-180 text-primary' : ''
                      }`}
                    />
                  </button>
                </h3>

                <AnimatePresence initial={false}>
                  {isOpen && (
                    <motion.div
                      id={answerId}
                      role="region"
                      aria-labelledby={questionId}
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.3, ease: 'easeInOut' }}
                    >
                      <div className="border-t border-border px-6 py-5">
                        <p className="text-muted-foreground leading-relaxed">{faq.answer}</p>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </motion.div>
      </div>
    </section>
  );
}

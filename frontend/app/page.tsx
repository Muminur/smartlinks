import type { Metadata } from 'next';
import {
  Header,
  Hero,
  Features,
  Pricing,
  Testimonials,
  FAQ,
  FinalCTA,
  Footer,
  CookieConsent,
} from '@/components/landing';

// Enable Incremental Static Regeneration - revalidate every 1 hour
export const revalidate = 3600;

// Static metadata for SEO
export const metadata: Metadata = {
  title: 'ShortLinks - Free URL Shortener with Analytics & Custom Domains',
  description: 'Create short, memorable links. Track clicks with real-time analytics. Custom domains, QR codes, and enterprise security. Free to use.',
  keywords: ['url shortener', 'link shortener', 'analytics', 'custom domains', 'qr code', 'link tracking'],
  openGraph: {
    title: 'ShortLinks - Free URL Shortener',
    description: 'Transform long URLs into powerful short links with real-time analytics, custom domains, and enterprise security.',
    type: 'website',
    url: 'https://shortlinks.app',
    images: [
      {
        url: '/og-image.png',
        width: 1200,
        height: 630,
        alt: 'ShortLinks - URL Shortener',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ShortLinks - Free URL Shortener',
    description: 'Create short, memorable links. Track clicks with real-time analytics.',
    images: ['/og-image.png'],
  },
};

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      {/* Navigation */}
      <Header />

      {/* Main Content */}
      <main id="main-content" className="flex-1">
        {/* Hero Section with URL Shortener */}
        <Hero />

        {/* Features Grid */}
        <section id="features">
          <Features />
        </section>

        {/* Pricing Section */}
        <Pricing />

        {/* Testimonials Section */}
        <section id="testimonials">
          <Testimonials />
        </section>

        {/* FAQ Section */}
        <section id="faq">
          <FAQ />
        </section>

        {/* Final CTA Section */}
        <FinalCTA />
      </main>

      {/* Footer */}
      <Footer />

      {/* Cookie Consent Banner */}
      <CookieConsent />
    </div>
  );
}

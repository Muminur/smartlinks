import type { Metadata } from 'next';
import {
  Header,
  Hero,
  Features,
  Pricing,
  HowItWorks,
  FAQ,
  FinalCTA,
  Footer,
  CookieConsent,
} from '@/components/landing';
import { AnnouncementBanner } from '@/components/sitewide/AnnouncementBanner';

// Enable Incremental Static Regeneration - revalidate every 1 hour
export const revalidate = 3600;

// Static metadata for SEO
export const metadata: Metadata = {
  title: 'ShortLinks - URL Shortener with Analytics, QR Codes & Custom Domains',
  description: 'Create short links and QR codes, and see clicks by country, device and referrer. The Free plan includes 50 active links; paid plans add custom domains and password-protected links.',
  keywords: ['url shortener', 'link shortener', 'analytics', 'custom domains', 'qr code', 'link tracking'],
  // openGraph/twitter are inherited from the root layout. Declaring them here
  // would replace them and drop the generated app/opengraph-image.
};

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <AnnouncementBanner />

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

        {/* How It Works Section */}
        <section id="how-it-works">
          <HowItWorks />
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

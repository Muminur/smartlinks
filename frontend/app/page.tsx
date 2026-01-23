'use client';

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

export default function Home() {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      {/* Navigation */}
      <Header />

      {/* Main Content */}
      <main className="flex-1">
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

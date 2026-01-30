import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Providers } from "@/providers";
import RateLimitNotification from "@/components/ui/RateLimitNotification";
import { WebVitalsReporter } from "@/components/analytics/WebVitalsReporter";
import { GoogleAnalytics } from "@/components/analytics/GoogleAnalytics";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "ShortLinks - Professional URL Shortener with Analytics",
  description: "Create short links with advanced analytics. Track clicks, understand your audience, and grow your business. Free plan available with 50 links. Custom domains, QR codes, and powerful insights.",
  keywords: ["url shortener", "link shortener", "short links", "analytics", "qr code", "custom domain", "link tracking", "marketing tools"],
  authors: [{ name: "ShortLinks" }],
  creator: "ShortLinks",
  publisher: "ShortLinks",
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'),
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "ShortLinks",
  },
  openGraph: {
    title: "ShortLinks - Professional URL Shortener with Analytics",
    description: "Create short links with advanced analytics. Track clicks, understand your audience, and grow your business.",
    url: process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000',
    siteName: "ShortLinks",
    locale: "en_US",
    type: "website",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "ShortLinks - URL Shortener",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "ShortLinks - Professional URL Shortener with Analytics",
    description: "Create short links with advanced analytics. Track clicks, understand your audience, and grow your business.",
    images: ["/og-image.png"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  verification: {
    google: "your-google-verification-code",
    // Add other verification codes as needed
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Viewport - Critical for mobile performance */}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />

        {/* Resource Hints for Performance */}
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://www.googletagmanager.com" />
        <link rel="dns-prefetch" href="https://www.google-analytics.com" />

        {/* PWA & Mobile Configuration */}
        <meta name="theme-color" content="#f97316" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        <link rel="apple-touch-icon" href="/icons/icon-192x192.png" />
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                const savedTheme = localStorage.getItem('ui-storage');
                if (savedTheme) {
                  const { state } = JSON.parse(savedTheme);
                  const theme = state.theme || 'system';
                  const root = document.documentElement;
                  root.classList.remove('light', 'dark');

                  if (theme === 'system') {
                    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
                    root.classList.add(systemTheme);
                  } else {
                    root.classList.add(theme);
                  }
                } else {
                  // Default to system theme if no saved preference
                  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
                  root.classList.add(systemTheme);
                }
              } catch (e) {
                // Fallback to light theme on error
                document.documentElement.classList.add('light');
              }
            `,
          }}
        />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-[100] focus:px-4 focus:py-2 focus:bg-orange-500 focus:text-white focus:rounded-md focus:outline-none focus:ring-2 focus:ring-orange-600 focus:ring-offset-2"
        >
          Skip to main content
        </a>
        <Providers>
          <WebVitalsReporter />
          <GoogleAnalytics gaId={process.env.NEXT_PUBLIC_GA_ID} />
          {children}
          <RateLimitNotification />
        </Providers>
      </body>
    </html>
  );
}

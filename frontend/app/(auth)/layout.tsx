import type { Metadata } from 'next';
import { AnnouncementBanner } from '@/components/sitewide/AnnouncementBanner';

export const metadata: Metadata = {
  title: 'Authentication - Shortlinks',
  description: 'Sign in or create an account to start shortening URLs',
};

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen flex flex-col">
      <AnnouncementBanner />
      <div className="flex flex-1 flex-col lg:flex-row">
        {/* Left side - Branding */}
        <div className="hidden lg:flex lg:w-1/2 relative overflow-hidden bg-gradient-to-br from-orange-500 via-orange-600 to-amber-600 p-12 items-center justify-center">
          {/* Decorative background elements */}
          <div className="absolute inset-0 overflow-hidden">
            <div className="absolute -top-40 -right-40 w-96 h-96 rounded-full bg-white/5 blur-3xl animate-pulse" />
            <div className="absolute -bottom-40 -left-40 w-96 h-96 rounded-full bg-white/5 blur-3xl animate-pulse" style={{ animationDelay: '1s' }} />
            <div className="absolute top-1/4 right-1/4 w-64 h-64 rounded-full bg-white/10 blur-2xl animate-pulse" style={{ animationDelay: '2s' }} />
          </div>

          {/* Grid pattern overlay */}
          <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0id2hpdGUiIHN0cm9rZS1vcGFjaXR5PSIwLjA1IiBzdHJva2Utd2lkdGg9IjEiLz48L3BhdHRlcm4+PC9kZWZzPjxyZWN0IHdpZHRoPSIxMDAlIiBoZWlnaHQ9IjEwMCUiIGZpbGw9InVybCgjZ3JpZCkiLz48L3N2Zz4=')] opacity-30" />

          <div className="relative max-w-md text-white z-10">
            <h1 className="text-5xl font-bold mb-4 tracking-tight">Shortlinks</h1>
            <p className="text-xl text-orange-50 mb-10 leading-relaxed">
              Create short, memorable links that drive engagement and track
              performance with powerful analytics.
            </p>
            <div className="space-y-5">
              <div className="flex items-start group">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 backdrop-blur-sm mr-4 flex-shrink-0 group-hover:bg-white/20 transition-colors">
                  <svg
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M13 10V3L4 14h7v7l9-11h-7z"
                    />
                  </svg>
                </div>
                <div>
                  <h3 className="font-semibold mb-1.5 text-lg">Lightning Fast</h3>
                  <p className="text-orange-50/90 text-sm leading-relaxed">
                    Create and share short links in seconds with our streamlined interface
                  </p>
                </div>
              </div>
              <div className="flex items-start group">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 backdrop-blur-sm mr-4 flex-shrink-0 group-hover:bg-white/20 transition-colors">
                  <svg
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"
                    />
                  </svg>
                </div>
                <div>
                  <h3 className="font-semibold mb-1.5 text-lg">Detailed Analytics</h3>
                  <p className="text-orange-50/90 text-sm leading-relaxed">
                    Track clicks, locations, devices, and engagement metrics in real-time
                  </p>
                </div>
              </div>
              <div className="flex items-start group">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/10 backdrop-blur-sm mr-4 flex-shrink-0 group-hover:bg-white/20 transition-colors">
                  <svg
                    className="h-5 w-5"
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
                    />
                  </svg>
                </div>
                <div>
                  <h3 className="font-semibold mb-1.5 text-lg">Link Controls</h3>
                  <p className="text-orange-50/90 text-sm leading-relaxed">
                    Expiry dates and click maximums on every plan, passwords on paid plans
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right side - Auth forms */}
        <div className="flex-1 flex items-center justify-center p-6 bg-gradient-to-br from-orange-50/50 via-amber-50/30 to-white dark:from-slate-950 dark:via-slate-900 dark:to-slate-950">
          <div className="w-full max-w-md">
            {/* Mobile logo */}
            <div className="lg:hidden text-center mb-8">
              <h1 className="text-3xl font-bold bg-gradient-to-r from-orange-500 to-amber-600 bg-clip-text text-transparent">
                Shortlinks
              </h1>
            </div>

            {children}
          </div>
        </div>
      </div>
    </div>
  );
}

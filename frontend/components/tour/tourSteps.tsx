import { Step } from 'react-joyride';

export const dashboardTourSteps: Step[] = [
  {
    target: 'body',
    content: (
      <div className="space-y-3">
        <h2 className="text-lg font-bold">Welcome to ShortLinks! 🎉</h2>
        <p>
          Let&apos;s take a quick tour to help you get started with shortening URLs,
          tracking analytics, and managing your links efficiently.
        </p>
      </div>
    ),
    placement: 'center',
    disableBeacon: true,
  },
  {
    target: '[data-tour="stats-cards"]',
    content: (
      <div className="space-y-2">
        <h3 className="font-semibold">Dashboard Overview</h3>
        <p>
          Here you can see your key metrics at a glance: total links created,
          total clicks, unique visitors, and click-through rates.
        </p>
      </div>
    ),
    placement: 'bottom',
  },
  {
    target: '[data-tour="sidebar-links"]',
    content: (
      <div className="space-y-2">
        <h3 className="font-semibold">Links Management</h3>
        <p>
          Navigate to the Links page to view all your shortened URLs, edit them,
          and track their performance.
        </p>
      </div>
    ),
    placement: 'right',
  },
  {
    target: '[data-tour="create-link"]',
    content: (
      <div className="space-y-2">
        <h3 className="font-semibold">Create Your First Link</h3>
        <p>
          Click here or use the Quick Actions button to create a new shortened URL.
          You can customize the slug, add tags, and set expiration dates.
        </p>
      </div>
    ),
    placement: 'bottom',
  },
  {
    target: '[data-tour="analytics-section"]',
    content: (
      <div className="space-y-2">
        <h3 className="font-semibold">Analytics & Insights</h3>
        <p>
          Track your link performance over time with detailed charts showing
          clicks, geographic data, devices, and more.
        </p>
      </div>
    ),
    placement: 'top',
  },
  {
    target: '[data-tour="quick-actions"]',
    content: (
      <div className="space-y-2">
        <h3 className="font-semibold">Quick Actions</h3>
        <p>
          Use this floating button to quickly create links, access settings,
          or perform common tasks from anywhere in the dashboard.
        </p>
      </div>
    ),
    placement: 'left',
  },
  {
    target: '[data-tour="user-menu"]',
    content: (
      <div className="space-y-2">
        <h3 className="font-semibold">Account Settings</h3>
        <p>
          Access your profile, subscription plan, billing information, and
          application settings from the user menu.
        </p>
      </div>
    ),
    placement: 'bottom',
  },
  {
    target: 'body',
    content: (
      <div className="space-y-3">
        <h2 className="text-lg font-bold">You&apos;re All Set! 🚀</h2>
        <p>
          You can restart this tour anytime from the Settings page.
          Happy link shortening!
        </p>
      </div>
    ),
    placement: 'center',
  },
];

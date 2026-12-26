import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FAQ } from '@/components/landing/FAQ';
import { Features } from '@/components/landing/Features';
import { FinalCTA } from '@/components/landing/FinalCTA';
import { HowItWorks } from '@/components/landing/HowItWorks';
import { stubBrowserApis } from './browser';

beforeAll(stubBrowserApis);

/** Every answer of the FAQ, by question; opening one closes the one before */
async function readFaq(): Promise<Record<string, string>> {
  const user = userEvent.setup();
  render(<FAQ />);
  const answers: Record<string, string> = {};
  for (const question of screen.getAllByRole('button')) {
    await user.click(question);
    expect(question).toHaveAttribute('aria-expanded', 'true');
    const answer = document.getElementById(question.getAttribute('aria-controls') ?? '');
    answers[question.textContent ?? ''] = answer?.textContent ?? '';
  }
  return answers;
}

describe('FAQ', () => {
  it('states the plans as the server enforces them', async () => {
    const answers = await readFaq();

    expect(answers['Is there a free plan?']).toMatch(
      /50 active links, 1,000 tracked clicks per month across all of your links/
    );
    expect(answers['Is there a free plan?']).toMatch(/30 days of analytics history/);
    expect(answers['Is there a free plan?']).toMatch(
      /does not include password-protected links or custom domains/
    );
    expect(answers['Can I use my own domain?']).toMatch(
      /Pro includes 1 custom domain, Business 10, and Enterprise has no limit/
    );
    expect(answers['What analytics do you provide?']).toMatch(
      /30 days on Free, 90 on Pro, 365 on Business and 730 on Enterprise/
    );
  });

  it('says what happens at a limit and after cancelling', async () => {
    const answers = await readFaq();

    expect(answers['What happens if I reach a plan limit?']).toMatch(
      /new links cannot be created.*existing links keep redirecting/i
    );
    expect(answers['Can I cancel anytime?']).toMatch(/moves to the Free plan/);
  });

  it('claims nothing the product does not do', async () => {
    const text = Object.entries(await readFaq()).flat().join('\n');

    expect(text).not.toMatch(/\bAPI\b|team|clicks per link|basic analytics|advanced analytics/i);
    expect(text).not.toMatch(/40%|click-through|DDoS|enterprise-grade|encrypted at rest/i);
    expect(text).not.toMatch(/UTM|custom reports|edit the destination|notify you/i);
  });
});

describe('Features', () => {
  it('describes six things the product does', () => {
    render(<Features />);

    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'No Sign-up Needed',
      'Click Analytics',
      'Link Controls',
      'Custom Domains',
      'QR Codes',
      'Link Management',
    ]);
    expect(document.body).not.toHaveTextContent(
      /sub-100ms|99\.9%|40%|DDoS|bank-grade|globally distributed|UTM|edit destinations|dynamic/i
    );
  });
});

describe('HowItWorks', () => {
  it('explains the product in three steps, with no testimonials', () => {
    render(<HowItWorks />);

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('How it works');
    const steps = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(steps.map((step) => within(step).getByRole('heading').textContent)).toEqual([
      'Paste a long URL',
      'Share the link or its QR code',
      'See who clicks',
    ]);

    const everyPlan = within(screen.getByRole('list', { name: 'Included in every plan' }));
    expect(everyPlan.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'Custom slugs',
      'QR codes',
      'Link expiry by date or clicks',
      'Click analytics',
      'CSV and JSON export',
      'CSV import',
    ]);
    expect(document.body).not.toHaveTextContent(/trusted by|testimonial|50,000|Sarah|TechCorp/i);
  });
});

describe('FinalCTA', () => {
  it('invites sign-up with facts about the Free plan', () => {
    render(<FinalCTA />);

    expect(document.body).toHaveTextContent(
      /The Free plan includes 50 active links and 1,000 tracked clicks per month/
    );
    expect(document.body).not.toHaveTextContent(/50,000|trust|forever/i);
  });

  it('cannot be slid sideways on a phone', () => {
    const { container } = render(<FinalCTA />);

    const section = container.querySelector('section');
    expect(section).toHaveClass('overflow-clip');
    expect(section).not.toHaveClass('overflow-hidden');
  });
});

describe('public pages', () => {
  const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8');
  const landing = readdirSync(join(process.cwd(), 'components/landing')).map(
    (file) => `components/landing/${file}`
  );
  const files = [
    ...landing,
    'app/page.tsx',
    'app/layout.tsx',
    'app/(auth)/layout.tsx',
    'public/manifest.json',
  ];

  /** Figures, customers and features that nothing in the product backs */
  const UNBACKED = [
    /\b\d[\d,.]*[KM]?\+(?![\w.\-\]])/, // "50,000+", "2.5M+"
    /\b\d+(\.\d+)?%/, // uptime and uplift percentages
    /uptime|SLA\b|DDoS|bank-grade|enterprise[- ]grade|enterprise security/i,
    /testimonial|trusted by|happy users/i,
    /team (member|collaboration)|API access|API key/i,
    /free trial|most popular|sub-100ms|globally distributed/i,
    /clicks per link|basic analytics|advanced analytics/i,
  ];

  it.each(files)('%s makes no unbacked claim', (file) => {
    // Class names such as "w-1/2" and "opacity-50" are not prose
    const prose = read(file).replace(/className="[^"]*"|className=\{`[^`]*`\}/g, '');
    for (const claim of UNBACKED) {
      expect(prose).not.toMatch(claim);
    }
  });
});

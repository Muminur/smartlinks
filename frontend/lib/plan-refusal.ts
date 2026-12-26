/**
 * Refusals the server makes because of what the caller's plan allows (its
 * PlanRefusalCode). Their message says what was reached; the remedy is another
 * plan, so the interface adds a way to the plans next to it.
 */
const PLAN_REFUSAL_CODES: readonly string[] = [
  // Creating or activating a link beyond the plan's number of active links
  'LINK_LIMIT_REACHED',
  // Creating a link when the period's tracked clicks are used up
  'CLICK_LIMIT_REACHED',
  'PASSWORD_PROTECTION_NOT_AVAILABLE',
  'CUSTOM_DOMAIN_NOT_AVAILABLE',
  // Every plan of the current table has custom slugs and QR codes, so the
  // server has no occasion for these two
  'CUSTOM_SLUG_NOT_AVAILABLE',
  'QR_NOT_AVAILABLE',
  // A row of an import that found the plan full
  'QUOTA_EXCEEDED',
  // Adding or accepting a custom domain: the plan has none, or all are in use
  'CUSTOM_DOMAINS_NOT_IN_PLAN',
  'DOMAIN_LIMIT_REACHED',
];

/** Where a user compares and changes plans */
export const PLANS_PATH = '/dashboard/subscription?tab=plans';

/** Whether an API error, or one item of a batch result, is a refusal by the plan */
export function isPlanRefusal(error: unknown): boolean {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && PLAN_REFUSAL_CODES.includes(code);
}

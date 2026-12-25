/** sessionStorage key holding where to go after an OAuth round trip */
export const OAUTH_RETURN_KEY = 'oauth-return';

/** `value` if it is a path on this site, otherwise the dashboard */
export function safeReturnPath(value: string | null | undefined): string {
  // Control characters are rejected because URL parsers drop them: "/\t/evil.com"
  if (!value || !/^\/(?![/\\])/.test(value) || /[\u0000-\u001f]/.test(value)) {
    return '/dashboard';
  }
  return value;
}

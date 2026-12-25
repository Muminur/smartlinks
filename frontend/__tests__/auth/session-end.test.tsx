import { signOut } from '@/lib/sign-out';
import { authApi } from '@/lib/api/auth';
import { useAuthStore } from '@/stores/auth-store';
import { STORAGE_KEYS } from '@/lib/constants';
import { errorWithWait } from '@/lib/utils/format-wait';

describe('signing out', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['never answers', () => new Promise<never>(() => {})],
    ['fails', () => Promise.reject(new Error('offline'))],
  ])('clears local state at once when the server %s', (_name, answer) => {
    useAuthStore.getState().setToken('t');
    const logout = jest.spyOn(authApi, 'logout').mockImplementation(answer);

    signOut();

    expect(logout).toHaveBeenCalledWith('t');
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)).toBeNull();
  });

  it('spells out the wait for a rate-limited call', () => {
    expect(errorWithWait({ status: 429, retryAfterSeconds: 900 }, 'x')).toContain('15 minutes');
    expect(errorWithWait({ status: 400, message: 'Bad' }, 'x')).toBe('Bad');
  });
});

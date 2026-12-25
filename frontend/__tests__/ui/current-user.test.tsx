import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCurrentUserSync } from '@/hooks/useCurrentUser';
import { authApi } from '@/lib/api/auth';
import { invalidateBilling } from '@/lib/api/billing';
import { useAuthStore } from '@/stores/auth-store';

const me = (type: string) =>
  ({ success: true, data: { user: { id: '1', plan: { type } } } }) as never;

describe('plan shown after a billing change', () => {
  it('refetches the user when billing data is invalidated', async () => {
    useAuthStore.getState().setToken('token');
    useAuthStore.getState().setUser({ id: '1', plan: { type: 'free' } } as never);
    jest
      .spyOn(authApi, 'getCurrentUser')
      .mockResolvedValueOnce(me('free'))
      .mockResolvedValue(me('business'));
    const client = new QueryClient();

    renderHook(() => useCurrentUserSync(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => expect(authApi.getCurrentUser).toHaveBeenCalledTimes(1));

    await act(() => invalidateBilling(client));

    await waitFor(() => expect(useAuthStore.getState().user?.plan.type).toBe('business'));
  });
});

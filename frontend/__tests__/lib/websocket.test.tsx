import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import api from '@/lib/axios';
import { websocketClient } from '@/lib/websocket';
import { useWebSocket } from '@/hooks/useWebSocket';

type Handler = (payload?: unknown) => void;

const mockHandlers = new Map<string, Handler>();
const mockSocket = {
  connected: true,
  on: (event: string, handler: Handler) => mockHandlers.set(event, handler),
  io: { on: jest.fn() },
  emit: jest.fn(),
  connect: jest.fn(),
  disconnect: jest.fn(),
};

jest.mock('socket.io-client', () => ({ io: jest.fn(() => mockSocket) }));

const receive = (event: string, payload?: unknown) => act(() => mockHandlers.get(event)?.(payload));

const connected = () => receive('connected', { socketId: 's', authenticated: true });

describe('websocket error codes', () => {
  const listeners = { onError: jest.fn(), onLinkRevoked: jest.fn() };
  let close: () => void;
  let get: jest.SpyInstance;

  beforeEach(() => {
    localStorage.setItem('auth-token', 't');
    jest.clearAllMocks();
    get = jest.spyOn(api, 'get').mockResolvedValue({});
    close = websocketClient.connect(listeners);
    connected();
  });

  afterEach(() => {
    close();
    jest.restoreAllMocks();
  });

  it('stays silent when the token expires and reconnects after one refresh', async () => {
    receive('error', { code: 'TOKEN_EXPIRED', message: 'Access token expired' });
    receive('connect_error', Object.assign(new Error('expired'), { data: { code: 'UNAUTHORIZED' } }));

    await waitFor(() => expect(mockSocket.connect).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenCalledTimes(1);
    expect(listeners.onError).not.toHaveBeenCalled();
    expect(mockSocket.disconnect).not.toHaveBeenCalled();

    // A second refusal is reported, and not retried again
    receive('connect_error', Object.assign(new Error('refused'), { data: { code: 'UNAUTHORIZED' } }));
    expect(listeners.onError).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('stops for good when the session ended, leaving it to the HTTP client', () => {
    get.mockRejectedValue({ status: 401 });

    receive('error', { code: 'SESSION_ENDED', message: 'Your session has ended' });

    expect(mockSocket.disconnect).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('/auth/me');
    expect(mockSocket.connect).not.toHaveBeenCalled();
    expect(listeners.onError).not.toHaveBeenCalled();
  });

  it('drops a revoked link quietly and refetches link lists', () => {
    const client = new QueryClient();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    const { unmount } = renderHook(() => useWebSocket({ linkId: 'abc' }), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });

    receive('error', { code: 'LINK_ACCESS_REVOKED', linkId: 'abc', message: 'Moved' });

    expect(listeners.onLinkRevoked).toHaveBeenCalledWith('abc');
    expect(listeners.onError).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['links'] });

    mockSocket.emit.mockClear();
    connected();
    unmount();
    expect(mockSocket.emit).not.toHaveBeenCalledWith(expect.stringMatching(/subscribe/), 'abc');
  });

  it('still reports other error codes', () => {
    receive('error', { code: 'SUBSCRIPTION_LIMIT', message: 'Too many' });
    expect(listeners.onError).toHaveBeenCalledWith(new Error('Too many'));
  });
});

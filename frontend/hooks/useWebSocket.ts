'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { websocketClient, type ConnectionState, type RealtimeClickEvent } from '@/lib/websocket';

interface UseWebSocketOptions {
  /** Receive clicks for this link */
  linkId?: string;
  /** Receive clicks for all of the signed-in user's links */
  subscribeToUserAnalytics?: boolean;
  /** Maximum number of clicks to keep in history */
  maxClickHistory?: number;
}

/**
 * Real-time click events. The connection is shared and closes when the last
 * component using it unmounts.
 */
export function useWebSocket({
  linkId,
  subscribeToUserAnalytics = false,
  maxClickHistory = 50,
}: UseWebSocketOptions = {}) {
  const [connectionState, setConnectionState] = useState<ConnectionState>(() =>
    websocketClient.getConnectionState()
  );
  const [recentClicks, setRecentClicks] = useState<RealtimeClickEvent[]>([]);
  const queryClient = useQueryClient();

  useEffect(
    () =>
      websocketClient.connect({
        onConnect: setConnectionState,
        onDisconnect: () => setConnectionState(websocketClient.getConnectionState()),
        onError: () => setConnectionState(websocketClient.getConnectionState()),
        onNewClick: (click) =>
          // A click can arrive through both the link room and the user room
          setRecentClicks((previous) =>
            previous.some((item) => item.id === click.id)
              ? previous
              : [click, ...previous].slice(0, maxClickHistory)
          ),
        onLinkRevoked: (revoked) => {
          setRecentClicks((previous) => previous.filter((item) => item.linkId !== revoked));
          void queryClient.invalidateQueries({ queryKey: ['links'] });
          void queryClient.invalidateQueries({ queryKey: ['recent-links'] });
        },
      }),
    [maxClickHistory, queryClient]
  );

  useEffect(
    () => (linkId ? websocketClient.subscribeToLink(linkId) : undefined),
    [linkId]
  );

  useEffect(
    () => (subscribeToUserAnalytics ? websocketClient.subscribeToUserAnalytics() : undefined),
    [subscribeToUserAnalytics]
  );

  return { isConnected: connectionState.connected, connectionState, recentClicks };
}

export default useWebSocket;

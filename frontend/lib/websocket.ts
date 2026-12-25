import { io, Socket } from 'socket.io-client';
import api from './axios';
import { API_URL, STORAGE_KEYS } from './constants';

/**
 * WebSocket URL: the API's origin (socket.io is served at /socket.io there)
 */
const WS_URL = process.env.NEXT_PUBLIC_WS_URL || new URL(API_URL).origin;

/**
 * Real-time click event from WebSocket
 */
export interface RealtimeClickEvent {
  id: string;
  linkId: string;
  slug: string;
  timestamp: string;
  country: string;
  countryCode: string;
  city: string;
  device: string;
  browser: string;
  os: string;
  referrer: string;
  referrerType: 'direct' | 'search' | 'social' | 'email' | 'other';
}

/**
 * Stats update event from WebSocket
 */
export interface StatsUpdateEvent {
  linkId: string;
  totalClicks: number;
  clicksToday: number;
  uniqueVisitors: number;
  timestamp: string;
}

/**
 * Connection state events
 */
export interface ConnectionState {
  connected: boolean;
  authenticated: boolean;
  socketId: string | null;
  error: string | null;
}

/**
 * WebSocket event handlers interface
 */
export interface WebSocketEventHandlers {
  onConnect?: (state: ConnectionState) => void;
  onDisconnect?: (reason: string) => void;
  onNewClick?: (click: RealtimeClickEvent) => void;
  onStatsUpdate?: (stats: StatsUpdateEvent) => void;
  onError?: (error: Error) => void;
  onReconnecting?: (attempt: number) => void;
  /** A subscribed link now belongs to someone else */
  onLinkRevoked?: (linkId: string) => void;
}

/**
 * WebSocket Client Service
 *
 * One shared Socket.io connection for any number of listeners. Failures are
 * silent: they are reported to listeners, and reconnection attempts are bounded.
 */
class WebSocketClient {
  private socket: Socket | null = null;
  private listeners = new Set<WebSocketEventHandlers>();
  private linkSubscriptions = new Map<string, number>();
  private userSubscriptions = 0;
  private retriedAuth = false;
  private state: ConnectionState = {
    connected: false,
    authenticated: false,
    socketId: null,
    error: null,
  };

  /** Registers a listener, connecting if needed. Returns the unsubscribe function. */
  public connect(handlers: WebSocketEventHandlers = {}): () => void {
    this.listeners.add(handlers);
    if (this.socket) {
      if (this.state.connected) handlers.onConnect?.(this.state);
    } else {
      this.open();
    }

    return () => {
      this.listeners.delete(handlers);
      if (this.listeners.size === 0) this.disconnect();
    };
  }

  private open(): void {
    const socket = io(WS_URL, {
      // Read on every (re)connection, so that a refreshed token is used
      auth: (send) => send({ token: localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN) }),
      transports: ['websocket', 'polling'],
      reconnectionAttempts: 5,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      timeout: 20000,
    });
    this.socket = socket;

    // The server sends this after the handshake, saying whether the token was accepted
    socket.on('connected', (data: { socketId: string; authenticated: boolean }) => {
      this.retriedAuth = false;
      this.setState({ connected: true, error: null, ...data });
      this.linkSubscriptions.forEach((_, linkId) => socket.emit('subscribe:link', linkId));
      if (this.userSubscriptions > 0) socket.emit('subscribe:user-analytics');
    });
    socket.on('disconnect', (reason: string) => {
      this.setState({ connected: false, socketId: null });
      this.listeners.forEach((l) => l.onDisconnect?.(reason));
    });
    socket.on('connect_error', (error: Error & { data?: { code?: string } }) => {
      // The server refuses expired tokens, and Socket.io does not retry a refusal.
      // The first one is routine: refresh quietly and report only a second.
      if (error.data?.code === 'UNAUTHORIZED' && !this.retriedAuth) {
        this.retriedAuth = true;
        this.reauthenticate(socket);
        return;
      }
      this.fail(error.message);
    });
    socket.on('error', (error: { code?: string; message: string; linkId?: string }) =>
      this.handleServerError(socket, error)
    );
    // Reconnection events are emitted by the manager, not the socket
    socket.io.on('reconnect_attempt', (attempt) => {
      this.listeners.forEach((l) => l.onReconnecting?.(attempt));
    });
    socket.io.on('reconnect_failed', () => this.fail('Live updates are unavailable'));

    socket.on('newClick', (click: RealtimeClickEvent) => {
      this.listeners.forEach((l) => l.onNewClick?.(click));
    });
    socket.on('statsUpdate', (stats: StatsUpdateEvent) => {
      this.listeners.forEach((l) => l.onStatsUpdate?.(stats));
    });
    // `globalClick` is deliberately ignored: it carries every user's clicks
  }

  private handleServerError(
    socket: Socket,
    { code, message, linkId }: { code?: string; message: string; linkId?: string }
  ): void {
    switch (code) {
      case 'TOKEN_EXPIRED':
        // The server closes the connection next; reconnecting picks up a new token
        return;
      case 'SESSION_ENDED':
        // Calling disconnect also stops Socket.io from reconnecting
        socket.disconnect();
        // Let the HTTP client find out and end the session as it normally would
        this.checkSession();
        return;
      case 'LINK_ACCESS_REVOKED':
        if (linkId) {
          this.linkSubscriptions.delete(linkId);
          this.listeners.forEach((l) => l.onLinkRevoked?.(linkId));
        }
        return;
      default:
        this.fail(message);
    }
  }

  private checkSession(): Promise<boolean> {
    if (!localStorage.getItem(STORAGE_KEYS.AUTH_TOKEN)) return Promise.resolve(false);
    return api.get('/auth/me').then(
      () => true,
      () => false
    );
  }

  /** Any authenticated request refreshes an expired token (see lib/axios) */
  private reauthenticate(socket: Socket): void {
    void this.checkSession().then((signedIn) => {
      if (this.socket !== socket) return;
      if (signedIn) socket.connect();
      else this.fail('Live updates are unavailable');
    });
  }

  private setState(patch: Partial<ConnectionState>): void {
    this.state = { ...this.state, ...patch };
    if (patch.connected) this.listeners.forEach((l) => l.onConnect?.(this.state));
  }

  private fail(message: string): void {
    this.state = { ...this.state, error: message };
    this.listeners.forEach((l) => l.onError?.(new Error(message)));
  }

  /** Returns the unsubscribe function */
  public subscribeToLink(linkId: string): () => void {
    const count = this.linkSubscriptions.get(linkId) ?? 0;
    this.linkSubscriptions.set(linkId, count + 1);
    if (count === 0 && this.socket?.connected) this.socket.emit('subscribe:link', linkId);

    return () => {
      // Already dropped because access was revoked
      if (!this.linkSubscriptions.has(linkId)) return;
      const remaining = (this.linkSubscriptions.get(linkId) ?? 1) - 1;
      if (remaining > 0) {
        this.linkSubscriptions.set(linkId, remaining);
        return;
      }
      this.linkSubscriptions.delete(linkId);
      if (this.socket?.connected) this.socket.emit('unsubscribe:link', linkId);
    };
  }

  /** Clicks on any of the signed-in user's links. The server has no unsubscribe. */
  public subscribeToUserAnalytics(): () => void {
    this.userSubscriptions += 1;
    if (this.socket?.connected) this.socket.emit('subscribe:user-analytics');
    return () => {
      this.userSubscriptions -= 1;
    };
  }

  public getConnectionState(): ConnectionState {
    return { ...this.state };
  }

  private disconnect(): void {
    this.socket?.disconnect();
    this.socket = null;
    this.retriedAuth = false;
    this.state = { connected: false, authenticated: false, socketId: null, error: null };
  }
}

// Export singleton instance
export const websocketClient = new WebSocketClient();

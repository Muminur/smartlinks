import { Server as HttpServer } from 'http';
import express from 'express';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { config } from '../config/env';
import { parseCorsOrigins, parseTrustProxy } from '../middleware/rateLimiter';
import Link from '../models/link.model';
import { UserRole } from '../types';
import { AppError, UnauthorizedError } from '../utils/errorHandler';
import { logger } from '../utils/logger';
import { authService } from './auth.service';

const GLOBAL_ROOM = 'analytics:global'; // Admins only
const linkRoom = (linkId: string): string => `link:${linkId}`;

const MAX_SUBSCRIPTIONS_PER_SOCKET = 50;
const MAX_CONNECTIONS_PER_USER = 10;
const MAX_CONNECTIONS_PER_IP = 100; // High, because offices and carriers share addresses
const MAX_TIMER_MS = 2 ** 31 - 1; // Longer timers fire immediately
const MAX_MESSAGE_BYTES = 16 * 1024; // Clients only ever send a token or a link ID

/** Codes sent in `connect_error` (as `data.code`) and in `error` events */
type SocketErrorCode =
  | 'UNAUTHORIZED'
  | 'CONNECTION_LIMIT'
  | 'INTERNAL_ERROR'
  | 'INVALID_LINK_ID'
  | 'LINK_ACCESS_DENIED'
  | 'SUBSCRIPTION_LIMIT'
  | 'LINK_ACCESS_REVOKED'
  | 'TOKEN_EXPIRED'
  | 'SESSION_ENDED';

/** Socket.IO forwards `data` to the client's `connect_error` handler */
const handshakeError = (code: SocketErrorCode, message: string): Error =>
  Object.assign(new Error(message), { data: { code } });

/** Lower-cased link ID, or null for anything but a 24-digit hex string */
const parseLinkId = (value: unknown): string | null =>
  typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value) ? value.toLowerCase() : null;

const addTo = (map: Map<string, Set<string>>, key: string, value: string): void => {
  const values = map.get(key) ?? new Set<string>();
  map.set(key, values.add(value));
};

const removeFrom = (map: Map<string, Set<string>>, key: string, value: string): void => {
  const values = map.get(key);
  values?.delete(value);
  if (values?.size === 0) {
    map.delete(key);
  }
};

/**
 * Click event data structure for WebSocket broadcasts
 */
export interface ClickEventData {
  linkId: string;
  userId: string;
  slug: string;
  timestamp: Date;
  location: {
    country: string | null;
    countryCode: string | null;
    region: string | null;
    city: string | null;
  };
  device: {
    type: 'mobile' | 'tablet' | 'desktop';
    brand: string | null;
    model: string | null;
  };
  os: {
    name: string | null;
    version: string | null;
  };
  browser: {
    name: string | null;
    version: string | null;
  };
  referrer: {
    url: string | null;
    domain: string | null;
    type: 'direct' | 'search' | 'social' | 'email' | 'other';
  };
}

/**
 * Extended socket interface with user data
 */
interface AuthenticatedSocket extends Socket {
  userId?: string;
  userRole?: string;
  sid?: string; // Login session of the access token
  /** Kept, because the address of a closed connection can no longer be read */
  clientIp?: string;
  tokenExpiresAt?: number; // Milliseconds since the epoch
}

interface DisconnectOptions {
  sid?: string;
  reason?: string;
}

/**
 * WebSocket Service - Manages real-time connections for analytics
 *
 * Features:
 * - JWT-based authentication; anonymous connections are refused
 * - Room-based broadcasting (per link, per user, and a global feed for admins)
 * - Connection tracking and management
 * - Graceful reconnection handling
 */
class WebSocketService {
  private io: SocketIOServer | null = null;
  private proxySettings = express(); // Only carries 'trust proxy', see resolveClientIp
  private activeConnections: Map<string, Set<string>> = new Map(); // userId -> Set of socketIds
  private ipConnections: Map<string, Set<string>> = new Map(); // client IP -> Set of socketIds
  private linkSubscriptions: Map<string, Set<string>> = new Map(); // linkId -> Set of socketIds
  // socketId -> linkIds, including those whose ownership check is still running
  private socketSubscriptions: Map<string, Set<string>> = new Map();

  /**
   * Initialize Socket.io server with HTTP server
   * @param httpServer - HTTP server instance
   * @returns Socket.io server instance
   */
  public initialize(httpServer: HttpServer): SocketIOServer {
    this.proxySettings.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
    this.io = new SocketIOServer(httpServer, {
      cors: {
        origin: parseCorsOrigins(config.CORS_ORIGIN || config.FRONTEND_URL), // Same as the HTTP API
        credentials: true,
        methods: ['GET', 'POST'],
      },
      pingTimeout: 60000, // 60 seconds
      pingInterval: 25000, // 25 seconds
      transports: ['websocket', 'polling'],
      maxHttpBufferSize: MAX_MESSAGE_BYTES,
    });

    // Authentication middleware
    this.io.use(this.authenticateSocket.bind(this));

    // Connection handler
    this.io.on('connection', this.handleConnection.bind(this));

    logger.info('WebSocket server initialized');
    return this.io;
  }

  /**
   * Authenticate socket connection using a JWT access token, taken from the handshake
   * `auth` payload or the Authorization header. Never from the URL, which gets logged.
   * @param socket - Socket instance
   * @param next - Next function; an error refuses the connection
   */
  private async authenticateSocket(
    socket: AuthenticatedSocket,
    next: (err?: Error) => void
  ): Promise<void> {
    try {
      const token =
        socket.handshake.auth?.token ??
        socket.handshake.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];

      if (!token || typeof token !== 'string') {
        throw new UnauthorizedError('Authentication required');
      }

      const { id, sid, exp } = authService.verifyAccessToken(token) as ReturnType<
        typeof authService.verifyAccessToken
      > & { exp?: number };

      // The account decides, not the token: it may since have been banned or demoted
      const user = await authService.getUserById(id);
      if (user.isBanned) {
        throw new UnauthorizedError('This account has been suspended');
      }
      if (sid && !user.sessions?.some((session) => session.sid === sid)) {
        throw new UnauthorizedError('Session has ended');
      }

      socket.userId = String(user._id);
      socket.userRole = user.role;
      socket.sid = sid;
      socket.tokenExpiresAt = exp && exp * 1000;
      socket.clientIp = this.resolveClientIp(socket);
    } catch (error) {
      if (error instanceof AppError && error.statusCode < 500) {
        logger.debug(`Socket connection refused: ${error.message}`);
        next(handshakeError('UNAUTHORIZED', error.message));
      } else {
        logger.error('Socket authentication error:', error);
        next(handshakeError('INTERNAL_ERROR', 'Authentication is temporarily unavailable'));
      }
      return;
    }

    if (this.isConnectionLimitReached(socket)) {
      next(handshakeError('CONNECTION_LIMIT', 'Too many connections'));
      return;
    }

    next();
  }

  /**
   * Client address as Express would report it (req.ip) under the HTTP app's
   * 'trust proxy' setting. Socket.IO requests do not pass through Express.
   */
  private resolveClientIp(socket: AuthenticatedSocket): string {
    const request = Object.create(express.request, {
      app: { value: this.proxySettings },
      headers: { value: socket.handshake.headers },
      socket: { value: socket.request.socket },
    }) as express.Request;
    return request.ip || socket.handshake.address;
  }

  private isConnectionLimitReached(socket: AuthenticatedSocket): boolean {
    const byUser = this.activeConnections.get(socket.userId ?? '')?.size ?? 0;
    const byIp = this.ipConnections.get(socket.clientIp ?? '')?.size ?? 0;
    return byUser >= MAX_CONNECTIONS_PER_USER || byIp >= MAX_CONNECTIONS_PER_IP;
  }

  private emitError(
    socket: AuthenticatedSocket,
    code: SocketErrorCode,
    message: string,
    linkId?: string
  ): void {
    socket.emit('error', { code, message, ...(linkId && { linkId }) });
  }

  /**
   * Handle new socket connection
   * @param socket - Connected socket instance
   */
  private handleConnection(socket: AuthenticatedSocket): void {
    const socketId = socket.id;
    const userId = socket.userId;

    // Checked again because simultaneous handshakes can all pass the first check
    if (!userId || this.isConnectionLimitReached(socket)) {
      this.emitError(socket, 'CONNECTION_LIMIT', 'Too many connections');
      socket.disconnect(true);
      return;
    }

    logger.info(`Socket connected: ${socketId} (user: ${userId})`);

    // Track connection
    addTo(this.activeConnections, userId, socketId);
    addTo(this.ipConnections, socket.clientIp ?? '', socketId);

    socket.join(`user:${userId}`);

    // The global feed carries every user's clicks (admin dashboard)
    if (socket.userRole === UserRole.ADMIN) {
      socket.join(GLOBAL_ROOM);
    }

    // Handle link subscription
    socket.on('subscribe:link', (linkId: unknown) => {
      void this.handleLinkSubscription(socket, linkId);
    });

    // Handle link unsubscription
    socket.on('unsubscribe:link', (linkId: unknown) => {
      this.handleLinkUnsubscription(socket, linkId);
    });

    // Handle user analytics subscription (all user's links)
    socket.on('subscribe:user-analytics', () => {
      socket.join(`user-analytics:${userId}`);
      logger.debug(`User ${userId} subscribed to user-analytics`);
    });

    // Handle ping/pong for connection health
    socket.on('ping', () => {
      socket.emit('pong', { timestamp: Date.now() });
    });

    // A connection lives no longer than the token that opened it
    const expiryTimer =
      socket.tokenExpiresAt &&
      setTimeout(
        () => this.endConnection(socket, 'TOKEN_EXPIRED', 'Access token expired'),
        Math.min(socket.tokenExpiresAt - Date.now(), MAX_TIMER_MS)
      ).unref();

    // Handle disconnection
    socket.on('disconnect', (reason) => {
      if (expiryTimer) clearTimeout(expiryTimer);
      this.handleDisconnection(socket, reason);
    });

    // Handle errors
    socket.on('error', (error) => {
      logger.error(`Socket error for ${socketId}:`, error);
    });

    // Send connection confirmation
    socket.emit('connected', {
      socketId,
      authenticated: true,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Handle link subscription request. Only the link's owner and admins may watch a link.
   * @param socket - Socket instance
   * @param rawLinkId - Link ID as sent by the client
   */
  private async handleLinkSubscription(
    socket: AuthenticatedSocket,
    rawLinkId: unknown
  ): Promise<void> {
    const linkId = parseLinkId(rawLinkId);
    if (!linkId) {
      this.emitError(socket, 'INVALID_LINK_ID', 'Invalid link ID');
      return;
    }

    const requested = this.socketSubscriptions.get(socket.id);
    if (!requested?.has(linkId) && (requested?.size ?? 0) >= MAX_SUBSCRIPTIONS_PER_SOCKET) {
      this.emitError(socket, 'SUBSCRIPTION_LIMIT', 'Too many link subscriptions', linkId);
      return;
    }

    // Reserve the slot before the lookup, so that a burst cannot exceed the limit
    addTo(this.socketSubscriptions, socket.id, linkId);

    try {
      const allowed = await this.canWatchLink(socket, linkId);

      // Unsubscribed or disconnected in the meantime
      if (!this.socketSubscriptions.get(socket.id)?.has(linkId)) {
        return;
      }

      if (!allowed) {
        this.handleLinkUnsubscription(socket, linkId);
        // Same answer for missing links, so that IDs cannot be probed
        this.emitError(socket, 'LINK_ACCESS_DENIED', 'Link not found or access denied', linkId);
        return;
      }
    } catch (error) {
      this.handleLinkUnsubscription(socket, linkId);
      logger.error('Link subscription error:', error);
      this.emitError(socket, 'INTERNAL_ERROR', 'Could not subscribe to link', linkId);
      return;
    }

    const roomName = linkRoom(linkId);
    socket.join(roomName);
    addTo(this.linkSubscriptions, linkId, socket.id);

    logger.debug(`Socket ${socket.id} subscribed to link: ${linkId}`);

    socket.emit('subscribed', { linkId, roomName });
  }

  private async canWatchLink(socket: AuthenticatedSocket, linkId: string): Promise<boolean> {
    const link = await Link.findById(linkId).select('userId').lean();
    if (!link) {
      return false;
    }
    return socket.userRole === UserRole.ADMIN || link.userId?.toString() === socket.userId;
  }

  /**
   * Handle link unsubscription request
   * @param socket - Socket instance
   * @param rawLinkId - Link ID as sent by the client
   */
  private handleLinkUnsubscription(socket: AuthenticatedSocket, rawLinkId: unknown): void {
    const linkId = parseLinkId(rawLinkId);
    if (!linkId) {
      return;
    }

    socket.leave(linkRoom(linkId));
    removeFrom(this.socketSubscriptions, socket.id, linkId);
    removeFrom(this.linkSubscriptions, linkId, socket.id);

    logger.debug(`Socket ${socket.id} unsubscribed from link: ${linkId}`);
  }

  /**
   * Tell a client why, then close its connection. The transport is closed rather than
   * the socket: socket.io-client then reconnects by itself, reading a fresh token, and
   * the handshake decides whether the user may still connect.
   */
  private endConnection(
    socket: AuthenticatedSocket,
    code: SocketErrorCode,
    message: string
  ): void {
    this.emitError(socket, code, message);

    // Closing waits until the client has read the message, which it may never do
    this.forgetSubscriptions(socket.id);
    for (const room of socket.rooms) {
      if (room !== socket.id) socket.leave(room);
    }
    socket.conn.close();
  }

  /**
   * Close a user's connections, e.g. after a ban, a role change or a logout. Does nothing
   * when the server is not running or the user is not connected.
   * @param userId - User ID
   * @param options.sid - Only close the connections of this login session (default: all)
   * @param options.reason - Shown to the user
   */
  public disconnectUser(
    userId: string,
    { sid, reason = 'Your session has ended' }: DisconnectOptions = {}
  ): void {
    for (const socketId of [...(this.activeConnections.get(userId) ?? [])]) {
      const socket: AuthenticatedSocket | undefined = this.io?.sockets.sockets.get(socketId);
      if (socket && (!sid || socket.sid === sid)) {
        this.endConnection(socket, 'SESSION_ENDED', reason);
      }
    }
  }

  /**
   * End every live subscription to a link. Must be called when a link changes owner:
   * ownership is only checked when subscribing.
   * @param linkId - Link ID
   */
  public dropLinkSubscribers(linkId: string): void {
    const room = this.io?.in(linkRoom(linkId));
    room?.emit('error', {
      code: 'LINK_ACCESS_REVOKED',
      message: 'This link now belongs to another account',
      linkId,
    });
    room?.socketsLeave(linkRoom(linkId));
    for (const socketId of this.linkSubscriptions.get(linkId) ?? []) {
      removeFrom(this.socketSubscriptions, socketId, linkId);
    }
    this.linkSubscriptions.delete(linkId);
  }

  /**
   * Handle socket disconnection
   * @param socket - Disconnected socket instance
   * @param reason - Disconnection reason
   */
  private handleDisconnection(socket: AuthenticatedSocket, reason: string): void {
    const socketId = socket.id;
    const userId = socket.userId;

    logger.info(`Socket disconnected: ${socketId} (reason: ${reason})`);

    // Remove from active connections
    if (userId) {
      removeFrom(this.activeConnections, userId, socketId);
    }
    removeFrom(this.ipConnections, socket.clientIp ?? '', socketId);

    this.forgetSubscriptions(socketId);
  }

  private forgetSubscriptions(socketId: string): void {
    for (const linkId of this.socketSubscriptions.get(socketId) ?? []) {
      removeFrom(this.linkSubscriptions, linkId, socketId);
    }
    this.socketSubscriptions.delete(socketId);
  }

  /**
   * Emit click event to relevant rooms
   * @param clickData - Click event data
   */
  public emitClickEvent(clickData: ClickEventData): void {
    if (!this.io) {
      logger.warn('WebSocket server not initialized, cannot emit click event');
      return;
    }

    const { linkId, userId, slug } = clickData;

    // Prepare event payload (sanitized for frontend)
    const eventPayload = {
      id: `${linkId}-${Date.now()}`,
      linkId,
      slug,
      timestamp: clickData.timestamp.toISOString(),
      country: clickData.location.country || 'Unknown',
      countryCode: clickData.location.countryCode || 'XX',
      city: clickData.location.city || 'Unknown',
      device: clickData.device.type,
      browser: clickData.browser.name || 'Unknown',
      os: clickData.os.name || 'Unknown',
      referrer: clickData.referrer.domain || 'Direct',
      referrerType: clickData.referrer.type,
    };

    // Emit to the link's room and its owner's room; one emit, so that a socket in
    // both receives the click once
    const rooms = [linkRoom(linkId)];
    if (userId) {
      rooms.push(`user-analytics:${userId}`);
    }
    this.io.to(rooms).emit('newClick', eventPayload);

    // Emit to global analytics room (admin dashboard)
    this.io.to(GLOBAL_ROOM).emit('globalClick', eventPayload);

    logger.debug(`Click event emitted for link: ${slug} (linkId: ${linkId})`);
  }

  /**
   * Emit stats update to specific link room
   * @param linkId - Link ID
   * @param stats - Updated statistics
   */
  public emitStatsUpdate(linkId: string, stats: {
    totalClicks: number;
    clicksToday: number;
    uniqueVisitors: number;
  }): void {
    if (!this.io) return;

    this.io.to(linkRoom(linkId)).emit('statsUpdate', {
      linkId,
      ...stats,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * Get count of active connections
   * @returns Number of active socket connections
   */
  public getActiveConnectionCount(): number {
    if (!this.io) return 0;
    return this.io.engine.clientsCount;
  }

  /**
   * Get count of authenticated users online
   * @returns Number of authenticated users with active connections
   */
  public getAuthenticatedUserCount(): number {
    return this.activeConnections.size;
  }

  /**
   * Get subscribers count for a specific link
   * @param linkId - Link ID
   * @returns Number of subscribers watching the link
   */
  public getLinkSubscriberCount(linkId: string): number {
    return this.linkSubscriptions.get(linkId)?.size || 0;
  }

  /**
   * Get all active room statistics
   * @returns Room statistics object
   */
  public getRoomStats(): {
    totalConnections: number;
    authenticatedUsers: number;
    linkRooms: number;
    globalRoomSize: number;
  } {
    const globalRoomSize = this.io?.sockets.adapter.rooms.get(GLOBAL_ROOM)?.size || 0;

    return {
      totalConnections: this.getActiveConnectionCount(),
      authenticatedUsers: this.getAuthenticatedUserCount(),
      linkRooms: this.linkSubscriptions.size,
      globalRoomSize,
    };
  }

  /**
   * Broadcast message to all connected clients
   * @param event - Event name
   * @param data - Event data
   */
  public broadcast(event: string, data: unknown): void {
    if (!this.io) return;
    this.io.emit(event, data);
  }

  /**
   * Send message to specific user
   * @param userId - User ID
   * @param event - Event name
   * @param data - Event data
   */
  public sendToUser(userId: string, event: string, data: unknown): void {
    if (!this.io) return;
    this.io.to(`user:${userId}`).emit(event, data);
  }

  /**
   * Get Socket.io server instance
   * @returns Socket.io server instance or null if not initialized
   */
  public getIO(): SocketIOServer | null {
    return this.io;
  }

  /**
   * Gracefully close all connections
   */
  public async close(): Promise<void> {
    if (this.io) {
      logger.info('Closing WebSocket server...');

      // Notify all clients
      this.io.emit('serverShutdown', { message: 'Server is shutting down' });

      // Close all connections
      const sockets = await this.io.fetchSockets();
      for (const socket of sockets) {
        socket.disconnect(true);
      }

      // Close server
      this.io.close();
      this.io = null;
      this.activeConnections.clear();
      this.ipConnections.clear();
      this.socketSubscriptions.clear();
      this.linkSubscriptions.clear();

      logger.info('WebSocket server closed');
    }
  }
}

// Export singleton instance
export const websocketService = new WebSocketService();

/** See WebSocketService.disconnectUser */
export const disconnectUser = (userId: string, options?: DisconnectOptions): void =>
  websocketService.disconnectUser(userId, options);

export default websocketService;

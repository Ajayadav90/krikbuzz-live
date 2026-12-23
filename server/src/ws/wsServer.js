import { WebSocket, WebSocketServer } from 'ws';
import {
  MAX_BUFFER_SIZE,
  WS_CLOSE_GOING_AWAY,
  WS_CLOSE_TRY_AGAIN_LATER,
  buildBallMessage,
  isAllowedOrigin,
  parseUpgradeRequest,
} from './wsProtocol.js';
import { createWsRooms } from './wsRooms.js';
import {
  createTrustedProxyMatcher,
  normalizeIpAddress,
  resolveClientIp,
} from '../utils/proxyTrust.js';

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_PAYLOAD_BYTES = 4 * 1024;
export const DEFAULT_MAX_TOTAL_CONNECTIONS = 500;
export const DEFAULT_MAX_CONNECTIONS_PER_IP = 10;
export const DEFAULT_MAX_BUFFERED_BYTES = 1024 * 1024;

const HTTP_STATUS_TEXT = {
  400: 'Bad Request',
  403: 'Forbidden',
  404: 'Not Found',
  429: 'Too Many Requests',
  503: 'Service Unavailable',
};

function normalizeIp(rawIp) {
  return normalizeIpAddress(rawIp) || 'unknown';
}

/**
 * Resolves a WebSocket upgrade client IP safely using the exact same explicit
 * trusted-proxy IP/CIDR allowlist and hop rules as Express.
 */
export function resolveUpgradeClientIp(
  req,
  { trustProxy = false, trustedProxyIps = [], trustedProxyMatcher = null } = {}
) {
  const matcher =
    trustedProxyMatcher ??
    (Array.isArray(trustedProxyIps) && trustedProxyIps.length > 0
      ? createTrustedProxyMatcher(trustedProxyIps)
      : null);

  return resolveClientIp({
    remoteAddress: req?.socket?.remoteAddress,
    forwardedFor: req?.headers?.['x-forwarded-for'],
    trustProxy,
    trustedProxyMatcher: matcher,
  });
}

function rejectUpgrade(socket, statusCode, message) {
  if (!socket || socket.destroyed) {
    return;
  }
  const statusText = HTTP_STATUS_TEXT[statusCode] || 'Error';
  const body = message || statusText;
  socket.write(
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
      'Connection: close\r\n' +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n` +
      body
  );
  socket.destroy();
}

function getSafeErrorTag(err) {
  return err?.code || err?.name || 'WS_ERROR';
}

/**
 * Creates the native `ws` WebSocket hub attached via noServer mode to the
 * existing HTTP server. Implements gap-free, duplicate-free buffer-then-drain
 * replay synchronization strictly per match room.
 */
export function createWebSocketHub({
  matchService,
  allowedOrigins = [],
  maxBufferSize = MAX_BUFFER_SIZE,
  maxTotalConnections = DEFAULT_MAX_TOTAL_CONNECTIONS,
  maxConnectionsPerIp = DEFAULT_MAX_CONNECTIONS_PER_IP,
  maxBufferedBytes = DEFAULT_MAX_BUFFERED_BYTES,
  trustProxy = false,
  trustedProxyIps = [],
  heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
  logger = console,
} = {}) {
  if (
    !matchService ||
    typeof matchService.getMatch !== 'function' ||
    (typeof matchService.getReplayBallsAfterSeq !== 'function' &&
      typeof matchService.getBallsAfterSeq !== 'function')
  ) {
    throw new TypeError(
      'matchService with getMatch and getReplayBallsAfterSeq (or getBallsAfterSeq) methods is required'
    );
  }
  if (!Number.isInteger(maxBufferSize) || maxBufferSize < 1) {
    throw new TypeError('maxBufferSize must be a positive integer');
  }
  if (!Number.isInteger(maxTotalConnections) || maxTotalConnections < 1) {
    throw new TypeError('maxTotalConnections must be a positive integer');
  }
  if (!Number.isInteger(maxConnectionsPerIp) || maxConnectionsPerIp < 1) {
    throw new TypeError('maxConnectionsPerIp must be a positive integer');
  }
  if (!Number.isInteger(maxBufferedBytes) || maxBufferedBytes < 1) {
    throw new TypeError('maxBufferedBytes must be a positive integer');
  }
  if (!Number.isInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 1) {
    throw new TypeError('heartbeatIntervalMs must be a positive integer');
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
  });
  const rooms = createWsRooms();
  const connectionsByIp = new Map();
  const trustedProxyMatcher = createTrustedProxyMatcher(trustedProxyIps);

  let totalConnections = 0;
  let attachedServer = null;
  let heartbeatTimer = null;
  let closing = false;
  let closePromise = null;

  function reserveConnection(clientIp) {
    if (totalConnections >= maxTotalConnections) {
      return { ok: false, status: 503, message: 'Server connection limit reached' };
    }
    const ipCount = connectionsByIp.get(clientIp) || 0;
    if (ipCount >= maxConnectionsPerIp) {
      return { ok: false, status: 429, message: 'Too many connections from this IP' };
    }

    let released = false;
    totalConnections += 1;
    connectionsByIp.set(clientIp, ipCount + 1);

    const release = () => {
      if (released) {
        return;
      }
      released = true;
      totalConnections = Math.max(0, totalConnections - 1);
      const current = connectionsByIp.get(clientIp) || 0;
      if (current <= 1) {
        connectionsByIp.delete(clientIp);
      } else {
        connectionsByIp.set(clientIp, current - 1);
      }
    };

    return { ok: true, release };
  }

  function cleanupClient(client) {
    if (client.closed) {
      return;
    }
    client.closed = true;
    client.buffer = [];
    rooms.removeClient(client.matchId, client);
    if (typeof client.releaseConnection === 'function') {
      client.releaseConnection();
    }
  }

  function sendJson(client, message) {
    const { ws } = client;
    if (client.closed || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const bufferedAmount = Number(ws.bufferedAmount || 0);
    if (bufferedAmount > maxBufferedBytes) {
      cleanupClient(client);
      try {
        ws.close(WS_CLOSE_TRY_AGAIN_LATER, 'Client backpressure limit exceeded');
      } catch {
        try {
          ws.terminate();
        } catch {
          // Already closed.
        }
      }
      return;
    }
    try {
      const payload = JSON.stringify(message);
      ws.send(payload, (err) => {
        if (err) {
          cleanupClient(client);
        }
      });
    } catch {
      cleanupClient(client);
    }
  }

  function deliverLiveEvent(client, event) {
    if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    const seq = event.ball.seq;
    if (seq <= client.lastSentSeq) {
      return;
    }

    if (client.syncing) {
      if (client.buffer.length >= maxBufferSize) {
        cleanupClient(client);
        try {
          client.ws.close(WS_CLOSE_TRY_AGAIN_LATER, 'Replay buffer overflow');
        } catch {
          try {
            client.ws.terminate();
          } catch {
            // Already closed.
          }
        }
        return;
      }
      client.buffer.push({ ball: event.ball, score: event.score ?? {} });
      return;
    }

    const message = buildBallMessage({
      matchId: client.matchId,
      ball: event.ball,
      score: event.score ?? {},
    });
    client.lastSentSeq = seq;
    sendJson(client, message);
  }

  /**
   * Broadcasts a committed persisted ball event to every subscriber in the match room.
   * Failures for one client never interrupt delivery to other clients.
   */
  function broadcastBall({ matchId, ball, score = {} } = {}) {
    if (
      closing ||
      typeof matchId !== 'string' ||
      matchId.trim().length === 0 ||
      !ball ||
      typeof ball !== 'object' ||
      !Number.isSafeInteger(ball.seq)
    ) {
      return;
    }

    const normalizedMatchId = matchId.trim();
    const clients = rooms.getClients(normalizedMatchId);
    for (const client of clients) {
      try {
        deliverLiveEvent(client, { ball, score });
      } catch {
        cleanupClient(client);
      }
    }
  }

  /**
   * Broadcasts non-ball room events (e.g., leaderboard, chat) to open subscribers
   * in the specified match room without touching lastSentSeq or ball replay buffers.
   */
  function broadcastMatchEvent(matchId, message) {
    if (
      closing ||
      typeof matchId !== 'string' ||
      matchId.trim().length === 0 ||
      !message ||
      typeof message !== 'object'
    ) {
      return;
    }

    const clients = rooms.getClients(matchId.trim());
    for (const client of clients) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      try {
        sendJson(client, message);
      } catch {
        cleanupClient(client);
      }
    }
  }

  async function handleConnection(ws, _req, { matchId, since, releaseConnection }) {
    const client = {
      ws,
      matchId,
      syncing: true,
      buffer: [],
      lastSentSeq: since,
      isAlive: true,
      closed: false,
      releaseConnection,
    };

    // CRITICAL: Subscribe to the room BEFORE querying missed balls so no live
    // commit occurring during replay can ever be missed.
    rooms.addClient(matchId, client);

    const onCleanup = () => cleanupClient(client);
    ws.on('pong', () => {
      client.isAlive = true;
    });
    ws.on('close', onCleanup);
    ws.on('error', onCleanup);

    let replayEntries;
    try {
      if (typeof matchService.getReplayBallsAfterSeq === 'function') {
        replayEntries = await matchService.getReplayBallsAfterSeq(matchId, since);
      } else {
        const missedBalls = await matchService.getBallsAfterSeq(matchId, since);
        replayEntries = missedBalls.map((ball) => ({ ball, score: {} }));
      }
    } catch (err) {
      logger.error(`[ws] Replay failed for match ${matchId}: ${getSafeErrorTag(err)}`);
      cleanupClient(client);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Replay unavailable');
      }
      return;
    }

    if (client.closed || closing || ws.readyState !== WebSocket.OPEN) {
      cleanupClient(client);
      return;
    }

    const orderedReplay = [...replayEntries].sort((a, b) => a.ball.seq - b.ball.seq);
    for (const entry of orderedReplay) {
      if (client.closed || ws.readyState !== WebSocket.OPEN) {
        cleanupClient(client);
        return;
      }
      const ball = entry?.ball;
      if (!ball || !Number.isSafeInteger(ball.seq) || ball.seq <= client.lastSentSeq) {
        continue;
      }
      const message = buildBallMessage({
        matchId,
        ball,
        score: entry?.score ?? {},
      });
      client.lastSentSeq = ball.seq;
      sendJson(client, message);
    }

    // CRITICAL: Drain buffered live events and flip syncing = false synchronously
    // with NO await between draining and switching to live mode.
    const buffered = client.buffer.sort((a, b) => a.ball.seq - b.ball.seq);
    client.buffer = [];

    for (const event of buffered) {
      if (client.closed || ws.readyState !== WebSocket.OPEN) {
        cleanupClient(client);
        return;
      }
      if (event.ball.seq <= client.lastSentSeq) {
        continue;
      }
      const message = buildBallMessage({
        matchId,
        ball: event.ball,
        score: event.score ?? {},
      });
      client.lastSentSeq = event.ball.seq;
      sendJson(client, message);
    }

    client.syncing = false;
  }

  wss.on('connection', (ws, req, context) => {
    handleConnection(ws, req, context).catch((err) => {
      logger.error(`[ws] Connection error: ${getSafeErrorTag(err)}`);
      if (typeof context?.releaseConnection === 'function') {
        context.releaseConnection();
      }
      try {
        ws.close(1011, 'Internal error');
      } catch {
        // Already closed.
      }
    });
  });

  async function handleUpgrade(req, socket, head) {
    if (closing) {
      rejectUpgrade(socket, 503, 'Server shutting down');
      return;
    }

    const parsed = parseUpgradeRequest(req.url);
    if (!parsed.ok) {
      rejectUpgrade(socket, parsed.status, parsed.message);
      return;
    }

    if (!isAllowedOrigin(req.headers?.origin, allowedOrigins)) {
      rejectUpgrade(socket, 403, 'Origin not allowed');
      return;
    }

    const clientIp = resolveUpgradeClientIp(req, {
      trustProxy,
      trustedProxyMatcher,
    });
    const reservation = reserveConnection(clientIp);
    if (!reservation.ok) {
      rejectUpgrade(socket, reservation.status, reservation.message);
      return;
    }

    let handedOff = false;
    const detachCloseListener = () => {
      if (typeof socket.off === 'function') {
        socket.off('close', releaseIfNotHandedOff);
      } else if (typeof socket.removeListener === 'function') {
        socket.removeListener('close', releaseIfNotHandedOff);
      }
    };
    const releaseIfNotHandedOff = () => {
      if (!handedOff) {
        detachCloseListener();
        reservation.release();
      }
    };

    // Guard against TCP aborts during getMatch() or mid-WebSocket handshake.
    if (typeof socket.once === 'function') {
      socket.once('close', releaseIfNotHandedOff);
    }

    try {
      await matchService.getMatch(parsed.matchId);
    } catch (err) {
      releaseIfNotHandedOff();
      if (err?.statusCode === 404) {
        rejectUpgrade(socket, 404, 'Match not found');
        return;
      }
      if (err?.statusCode === 400) {
        rejectUpgrade(socket, 400, 'Invalid matchId');
        return;
      }
      logger.error(`[ws] Upgrade lookup failed for match ${parsed.matchId}: ${getSafeErrorTag(err)}`);
      rejectUpgrade(socket, 503, 'Service unavailable');
      return;
    }

    if (closing || socket.destroyed) {
      releaseIfNotHandedOff();
      if (!socket.destroyed) {
        socket.destroy();
      }
      return;
    }

    try {
      wss.handleUpgrade(req, socket, head, (ws) => {
        if (closing || socket.destroyed) {
          releaseIfNotHandedOff();
          try {
            ws.terminate();
          } catch {
            // Already closed.
          }
          return;
        }
        handedOff = true;
        detachCloseListener();
        wss.emit('connection', ws, req, {
          ...parsed,
          clientIp,
          releaseConnection: reservation.release,
        });
      });
    } catch (err) {
      releaseIfNotHandedOff();
      logger.error(`[ws] Upgrade failed for match ${parsed.matchId}: ${getSafeErrorTag(err)}`);
      if (!socket.destroyed) {
        socket.destroy();
      }
    }
  }

  function runHeartbeatTick() {
    for (const client of rooms.getAllClients()) {
      if (client.closed) {
        continue;
      }
      if (!client.isAlive) {
        cleanupClient(client);
        try {
          client.ws.terminate();
        } catch {
          // Already terminated.
        }
        continue;
      }
      client.isAlive = false;
      try {
        client.ws.ping();
      } catch {
        cleanupClient(client);
      }
    }
  }

  function startHeartbeat() {
    if (heartbeatTimer !== null) {
      return;
    }
    heartbeatTimer = setInterval(runHeartbeatTick, heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  }

  function stopHeartbeat() {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function attachToServer(server) {
    if (!server || typeof server.on !== 'function') {
      throw new TypeError('HTTP server instance is required');
    }
    if (attachedServer === server) {
      return;
    }
    attachedServer = server;
    server.on('upgrade', handleUpgrade);
    startHeartbeat();
  }

  async function close() {
    closing = true;
    if (closePromise) {
      return closePromise;
    }

    stopHeartbeat();

    if (attachedServer && typeof attachedServer.off === 'function') {
      attachedServer.off('upgrade', handleUpgrade);
      attachedServer = null;
    } else if (attachedServer && typeof attachedServer.removeListener === 'function') {
      attachedServer.removeListener('upgrade', handleUpgrade);
      attachedServer = null;
    }

    const clients = rooms.getAllClients();
    for (const client of clients) {
      cleanupClient(client);
      if (
        client.ws.readyState === WebSocket.OPEN ||
        client.ws.readyState === WebSocket.CONNECTING
      ) {
        try {
          client.ws.close(WS_CLOSE_GOING_AWAY, 'Server shutting down');
        } catch {
          try {
            client.ws.terminate();
          } catch {
            // Already closed.
          }
        }
      }
    }
    rooms.clear();

    closePromise = new Promise((resolve) => {
      wss.close(() => resolve());
    });

    return closePromise;
  }

  return {
    attachToServer,
    broadcastBall,
    broadcastMatchEvent,
    close,
    getRoomCount: () => rooms.getRoomCount(),
    getClientCount: (matchId) => rooms.getClientCount(matchId),
    getTotalConnections: () => totalConnections,
    getIpConnectionCount: (ip) => connectionsByIp.get(normalizeIp(ip)) || 0,
    _wss: wss,
  };
}

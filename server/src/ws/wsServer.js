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

const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;
const MAX_PAYLOAD_BYTES = 4 * 1024;

const HTTP_STATUS_TEXT = {
  400: 'Bad Request',
  403: 'Forbidden',
  404: 'Not Found',
  503: 'Service Unavailable',
};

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
  if (!Number.isInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 1) {
    throw new TypeError('heartbeatIntervalMs must be a positive integer');
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD_BYTES,
  });
  const rooms = createWsRooms();

  let attachedServer = null;
  let heartbeatTimer = null;
  let closing = false;
  let closePromise = null;

  function cleanupClient(client) {
    if (client.closed) {
      return;
    }
    client.closed = true;
    client.buffer = [];
    rooms.removeClient(client.matchId, client);
  }

  function sendJson(client, message) {
    const { ws } = client;
    if (client.closed || ws.readyState !== WebSocket.OPEN) {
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

  async function handleConnection(ws, _req, { matchId, since }) {
    const client = {
      ws,
      matchId,
      syncing: true,
      buffer: [],
      lastSentSeq: since,
      isAlive: true,
      closed: false,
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

    try {
      await matchService.getMatch(parsed.matchId);
    } catch (err) {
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
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, parsed);
    });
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
    _wss: wss,
  };
}

import 'dotenv/config';
import http from 'node:http';
import { parseEnv } from './config/env.js';
import { initPool, checkDatabaseConnection, closePool } from './db/pool.js';
import { createAuthService } from './services/authService.js';
import { createPredictionService } from './services/predictionService.js';
import { createChatService } from './services/chatService.js';
import { createAiAssistantService } from './services/aiAssistantService.js';
import { createInningsSummaryService } from './services/inningsSummaryService.js';
import { createModerationProvider } from './ai/moderationProvider.js';
import { createAssistantProvider } from './ai/assistantProvider.js';
import { createOverSettlementHandler } from './services/overSettlementHandler.js';
import { createApp } from './app.js';
import { buildChatMessage } from './ws/wsProtocol.js';
import { createWebSocketHub } from './ws/wsServer.js';
import {
  createGracefulShutdown,
  createLiveEngine,
  getSafeErrorTag,
  registerFatalHandlers,
} from './liveEngine.js';

const env = parseEnv(process.env);

let authService;
let predictionService;
let chatService;
let aiAssistantService;
let inningsSummaryService;
let liveEngine = null;
let wsHub = null;
let handleOverSettlement = null;

if (env.databaseUrl) {
  const pool = initPool(env.databaseUrl);
  authService = createAuthService({
    db: pool,
    jwtConfig: {
      jwtSecret: env.jwtSecret,
      jwtExpiresIn: env.jwtExpiresIn,
    },
  });
  liveEngine = createLiveEngine({
    pool,
    onBallPersisted: async (event) => {
      if (wsHub) {
        wsHub.broadcastBall(event);
      }
      if (handleOverSettlement) {
        await handleOverSettlement(event);
      }
    },
    logger: console,
  });
  predictionService = createPredictionService({
    db: pool,
    matchQueries: liveEngine.matchQueries,
  });
  const moderationProvider = createModerationProvider({
    env,
    logger: console,
  });
  const assistantProvider = createAssistantProvider({
    env,
    logger: console,
  });
  aiAssistantService = createAiAssistantService({
    matchService: liveEngine.matchService,
    assistantProvider,
    logger: console,
  });
  inningsSummaryService = createInningsSummaryService({
    matchService: liveEngine.matchService,
    summaryProvider: assistantProvider,
    logger: console,
  });
  chatService = createChatService({
    db: pool,
    matchQueries: liveEngine.matchQueries,
    moderateMessage: moderationProvider.moderateMessage,
    onMessagePersisted: ({ matchId, message }) => {
      if (wsHub) {
        wsHub.broadcastMatchEvent(matchId, buildChatMessage({ matchId, message }));
      }
    },
    logger: console,
  });
  wsHub = createWebSocketHub({
    matchService: liveEngine.matchService,
    allowedOrigins: env.corsOrigins,
    maxTotalConnections: env.wsMaxConnections,
    maxConnectionsPerIp: env.wsMaxConnectionsPerIp,
    trustProxy: env.trustProxy,
    trustedProxyIps: env.trustedProxyIps,
    logger: console,
  });
  handleOverSettlement = createOverSettlementHandler({
    predictionService,
    broadcastEvent: (matchId, message) => wsHub.broadcastMatchEvent(matchId, message),
    logger: console,
  });
} else {
  console.warn('[startup] DATABASE_URL is not set; /health will report database as not_configured.');
}

const app = createApp({
  env,
  dbHealthCheck: checkDatabaseConnection,
  authService,
  predictionService,
  chatService,
  aiAssistantService,
  inningsSummaryService,
});

// Using an explicit http.Server allows ws.WebSocketServer (noServer) to share this port.
const server = http.createServer(app);
if (wsHub) {
  wsHub.attachToServer(server);
}

let shuttingDown = false;
const shutdown = createGracefulShutdown({
  server,
  liveEngine,
  wsHub,
  closePoolFn: closePool,
  logger: console,
});

function requestShutdown(signal, options) {
  shuttingDown = true;
  return shutdown(signal, options);
}

process.on('SIGINT', () => {
  requestShutdown('SIGINT');
});
process.on('SIGTERM', () => {
  requestShutdown('SIGTERM');
});
registerFatalHandlers({
  onFatal: (eventName) => requestShutdown(eventName, { exitCode: 1, fatal: true }),
  logger: console,
});

async function startServer() {
  if (liveEngine) {
    try {
      const { match, startResult } = await liveEngine.startDemoMatch();
      if (startResult.reason === 'shutting_down' || shuttingDown) {
        return;
      }
      console.log(
        `[startup] Demo match '${match.id}' status is '${match.status}'; simulator started: ${startResult.started}.`
      );
    } catch (err) {
      console.error(`[startup] Failed to start demo live match engine (${getSafeErrorTag(err)}).`);
      await requestShutdown('STARTUP_FAILURE', { exitCode: 1 });
      return;
    }
  } else {
    console.warn('[startup] Live match engine skipped because DATABASE_URL is not configured.');
  }

  if (shuttingDown) {
    return;
  }

  await new Promise((resolve) => {
    const onError = async (err) => {
      console.error(`[startup] Failed to bind HTTP server (${getSafeErrorTag(err)}).`);
      await requestShutdown('LISTEN_FAILURE', { exitCode: 1 });
      resolve();
    };

    server.once('error', onError);
    server.listen(env.port, () => {
      server.removeListener('error', onError);
      console.log(`[startup] Krikbuzz Live API listening on http://localhost:${env.port} (${env.nodeEnv})`);
      resolve();
    });
  });
}

startServer().catch(async (err) => {
  console.error(`[startup] Unexpected startup error (${getSafeErrorTag(err)}).`);
  await requestShutdown('STARTUP_FAILURE', { exitCode: 1 });
});

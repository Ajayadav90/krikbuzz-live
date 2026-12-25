import 'dotenv/config';
import http from 'node:http';
import { getStartupDiagnostics, parseEnv } from './config/env.js';
import { initPool, checkDatabaseConnection, closePool } from './db/pool.js';
import { createAuthService } from './services/authService.js';
import { createPredictionService } from './services/predictionService.js';
import { createChatService } from './services/chatService.js';
import { createAiAssistantService } from './services/aiAssistantService.js';
import { createInningsSummaryService } from './services/inningsSummaryService.js';
import { createModerationProvider } from './ai/moderationProvider.js';
import { createAssistantProvider } from './ai/assistantProvider.js';
import { createCommentaryService } from './services/commentaryService.js';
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
for (const diagnostic of getStartupDiagnostics(env)) {
  if (diagnostic.level === 'warn') {
    console.warn(`[startup][warn] (${diagnostic.code}) ${diagnostic.message}`);
  } else {
    console.log(`[startup] (${diagnostic.code}) ${diagnostic.message}`);
  }
}

let authService;
let predictionService;
let chatService;
let aiAssistantService;
let inningsSummaryService;
let liveEngine = null;
let wsHub = null;
let handleOverSettlement = null;
let commentaryService = null;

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
    loopDemo: true,
    onRoundStarted: (event) => wsHub?.broadcastMatchEvent(event.matchId, { type: 'round', ...event }),
    onBallPersisted: async (event) => {
      if (wsHub) {
        wsHub.broadcastBall(event);
      }
      // AI enrichment is deliberately independent of realtime ball delivery.
      void commentaryService?.enrich(event);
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
  commentaryService = createCommentaryService({
    provider: assistantProvider,
    matchQueries: liveEngine.matchQueries,
    broadcast: (matchId, message) => wsHub.broadcastMatchEvent(matchId, message),
  });
  handleOverSettlement = createOverSettlementHandler({
    predictionService,
    broadcastEvent: (matchId, message) => wsHub.broadcastMatchEvent(matchId, message),
    logger: console,
  });
}

const app = createApp({
  env,
  dbHealthCheck: checkDatabaseConnection,
  authService,
  matchService: liveEngine?.matchService,
  startSimulation: liveEngine?.startSimulation,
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
  commentaryService?.stop();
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

    const onListening = () => {
      server.removeListener('error', onError);
      const displayHost = env.host || 'localhost';
      console.log(
        `[startup] Krikbuzz Live API listening on http://${displayHost}:${env.port} (${env.nodeEnv})`
      );
      resolve();
    };

    server.once('error', onError);
    if (env.host) {
      server.listen(env.port, env.host, onListening);
    } else {
      server.listen(env.port, onListening);
    }
  });
}

startServer().catch(async (err) => {
  console.error(`[startup] Unexpected startup error (${getSafeErrorTag(err)}).`);
  await requestShutdown('STARTUP_FAILURE', { exitCode: 1 });
});

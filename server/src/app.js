import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { notFoundHandler } from './middleware/notFound.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { createAuthRouter } from './routes/authRoutes.js';
import { createMatchRouter } from './routes/matchRoutes.js';
import { createExpressTrustProxy } from './utils/proxyTrust.js';

/**
 * Creates the Express application without binding a network port.
 * This allows integration tests (supertest) to run cleanly in isolation
 * and lets index.js attach a native ws WebSocketServer to the same http.Server.
 */
export function createApp({
  env,
  dbHealthCheck,
  authService,
  matchService,
  startSimulation,
  predictionService,
  chatService,
  aiAssistantService,
  inningsSummaryService,
  signAccessTokenFn,
  signupRateLimiter,
  loginRateLimiter,
  summaryRateLimiter,
}) {
  const app = express();

  app.disable('x-powered-by');
  app.set(
    'trust proxy',
    createExpressTrustProxy({
      trustProxy: env?.trustProxy ?? false,
      trustedProxyIps: env?.trustedProxyIps ?? [],
    })
  );
  app.use(helmet());

  app.use(
    cors({
      origin(origin, callback) {
        // Allow server-to-server requests, curl, and same-origin probes with no Origin header.
        if (!origin) return callback(null, true);
        if (env.corsOrigins.includes(origin)) return callback(null, true);
        return callback(null, false);
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '100kb' }));

  // Liveness endpoint (exact contract: 200 {"status":"ok"}; does not query PostgreSQL).
  app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });

  // Readiness endpoint (checks PostgreSQL connectivity; 200 connected, 503 degraded).
  app.get('/health', async (_req, res) => {
    const database = await dbHealthCheck();
    const isHealthy = database.status === 'connected';
    res.status(isHealthy ? 200 : 503).json({
      status: isHealthy ? 'ok' : 'degraded',
      service: 'krikbuzz-live-api',
      timestamp: new Date().toISOString(),
      database,
    });
  });

  if (authService) {
    app.use(
      '/api/auth',
      createAuthRouter({
        authService,
        jwtConfig: {
          jwtSecret: env.jwtSecret,
          jwtExpiresIn: env.jwtExpiresIn,
        },
        signAccessTokenFn,
        signupRateLimiter,
        loginRateLimiter,
      })
    );
  }

  if (matchService || startSimulation || predictionService || chatService || aiAssistantService || inningsSummaryService) {
    app.use(
      '/api/matches',
      createMatchRouter({
        matchService,
        startSimulation,
        predictionService: predictionService ?? null,
        chatService: chatService ?? null,
        aiAssistantService: aiAssistantService ?? null,
        inningsSummaryService: inningsSummaryService ?? null,
        jwtConfig: {
          jwtSecret: env.jwtSecret,
          jwtExpiresIn: env.jwtExpiresIn,
        },
        summaryRateLimiter,
      })
    );
  }

  app.use(notFoundHandler);
  app.use(createErrorHandler({ nodeEnv: env.nodeEnv }));

  return app;
}

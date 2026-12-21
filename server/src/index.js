import 'dotenv/config';
import http from 'node:http';
import { parseEnv } from './config/env.js';
import { initPool, checkDatabaseConnection, closePool } from './db/pool.js';
import { createApp } from './app.js';

const env = parseEnv(process.env);

if (env.databaseUrl) {
  initPool(env.databaseUrl);
} else {
  console.warn('[startup] DATABASE_URL is not set; /health will report database as not_configured.');
}

const app = createApp({ env, dbHealthCheck: checkDatabaseConnection });

// Using an explicit http.Server allows ws.WebSocketServer to share this port in Phase 5.
const server = http.createServer(app);

server.listen(env.port, () => {
  console.log(`[startup] Krikbuzz Live API listening on http://localhost:${env.port} (${env.nodeEnv})`);
});

async function shutdown(signal) {
  console.log(`[shutdown] Received ${signal}; closing server and PostgreSQL pool...`);
  server.close(async () => {
    try {
      await closePool();
      process.exit(0);
    } catch (err) {
      console.error('[shutdown] Error closing PostgreSQL pool:', err);
      process.exit(1);
    }
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

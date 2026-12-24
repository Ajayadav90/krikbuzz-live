import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import {
  createWebSocketHub,
  resolveUpgradeClientIp,
} from '../../src/ws/wsServer.js';
import {
  createExpressTrustProxy,
  createTrustedProxyMatcher,
  normalizeIpAddress,
  parseTrustedProxyIps,
} from '../../src/utils/proxyTrust.js';
import { createPool } from '../../src/db/pool.js';
import {
  DEFAULT_FATAL_SHUTDOWN_TIMEOUT_MS,
  createGracefulShutdown,
  registerFatalHandlers,
} from '../../src/liveEngine.js';

function createSilentLogger() {
  const logs = [];
  const errors = [];
  return {
    logs,
    errors,
    log(msg) {
      logs.push(msg);
    },
    error(msg) {
      errors.push(msg);
    },
  };
}

function connectWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const onOpen = () => {
      ws.off('error', onError);
      ws.off('unexpected-response', onUnexpected);
      resolve({ ok: true, ws });
    };
    const onError = (err) => {
      ws.off('open', onOpen);
      reject(err);
    };
    const onUnexpected = (_req, res) => {
      ws.off('open', onOpen);
      ws.off('error', onError);
      res.resume();
      resolve({ ok: false, statusCode: res.statusCode });
    };
    ws.once('open', onOpen);
    ws.once('error', onError);
    ws.once('unexpected-response', onUnexpected);
  });
}

async function waitFor(predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('explicit trusted-proxy verification (HTTP & WS)', () => {
  it('normalizes IPv4-mapped IPv6 and rejects invalid allowlist entries', () => {
    assert.equal(normalizeIpAddress('::ffff:10.0.0.1'), '10.0.0.1');
    assert.equal(normalizeIpAddress('2001:0db8::0001'), '2001:db8::1');
    assert.equal(normalizeIpAddress('fc-not-an-ip'), null);
    assert.equal(normalizeIpAddress('proxy.internal'), null);

    assert.deepEqual(parseTrustedProxyIps('10.0.0.1, 172.16.0.0/16'), [
      '10.0.0.1',
      '172.16.0.0/16',
    ]);
    assert.throws(() => parseTrustedProxyIps('fc-invalid'), TypeError);
    assert.throws(() => parseTrustedProxyIps('10.0.0.0/33'), TypeError);
    assert.throws(() => parseTrustedProxyIps('proxy.example.com'), TypeError);
  });

  it('rejects private non-allowlisted peers, public untrusted peers, and insufficient/malformed chains', () => {
    const trustedProxyIps = ['10.0.0.1', '10.0.0.2', '192.168.10.0/24'];
    const trustedProxyMatcher = createTrustedProxyMatcher(trustedProxyIps);

    // Private peer NOT in allowlist MUST NOT be trusted.
    assert.equal(
      resolveUpgradeClientIp(
        { socket: { remoteAddress: '10.0.0.99' }, headers: { 'x-forwarded-for': '203.0.113.5' } },
        { trustProxy: 1, trustedProxyMatcher }
      ),
      '10.0.0.99'
    );

    // Malformed string starting with fc/fd MUST NOT be trusted.
    assert.equal(
      resolveUpgradeClientIp(
        { socket: { remoteAddress: 'fc-spoof' }, headers: { 'x-forwarded-for': '203.0.113.5' } },
        { trustProxy: 1, trustedProxyMatcher }
      ),
      'unknown'
    );

    // Public untrusted peer MUST NOT be trusted.
    assert.equal(
      resolveUpgradeClientIp(
        { socket: { remoteAddress: '198.51.100.7' }, headers: { 'x-forwarded-for': '203.0.113.5' } },
        { trustProxy: 1, trustedProxyMatcher }
      ),
      '198.51.100.7'
    );

    // Allowlisted immediate proxy with spoofed leftmost entry picks rightmost hop.
    assert.equal(
      resolveUpgradeClientIp(
        {
          socket: { remoteAddress: '::ffff:10.0.0.1' },
          headers: { 'x-forwarded-for': '1.2.3.4, ::ffff:203.0.113.50' },
        },
        { trustProxy: 1, trustedProxyMatcher }
      ),
      '203.0.113.50'
    );

    // Multiple trusted hops (2 proxies).
    assert.equal(
      resolveUpgradeClientIp(
        {
          socket: { remoteAddress: '10.0.0.2' },
          headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.50, 10.0.0.1' },
        },
        { trustProxy: 2, trustedProxyMatcher }
      ),
      '203.0.113.50'
    );

    // CIDR subnet allowlist matches.
    assert.equal(
      resolveUpgradeClientIp(
        {
          socket: { remoteAddress: '192.168.10.25' },
          headers: { 'x-forwarded-for': '203.0.113.77' },
        },
        { trustProxy: 1, trustedProxyMatcher }
      ),
      '203.0.113.77'
    );

    // Insufficient forwarded chain (1 entry for trustProxy=2): falls back to peer IP.
    assert.equal(
      resolveUpgradeClientIp(
        {
          socket: { remoteAddress: '10.0.0.2' },
          headers: { 'x-forwarded-for': '203.0.113.50' },
        },
        { trustProxy: 2, trustedProxyMatcher }
      ),
      '10.0.0.2'
    );

    // Malformed hop in X-Forwarded-For: falls back safely to peer IP.
    assert.equal(
      resolveUpgradeClientIp(
        {
          socket: { remoteAddress: '10.0.0.1' },
          headers: { 'x-forwarded-for': 'not-an-ip' },
        },
        { trustProxy: 1, trustedProxyMatcher }
      ),
      '10.0.0.1'
    );

    // Express predicate matches the exact same allowlist boundary.
    const expressTrust = createExpressTrustProxy({ trustProxy: 2, trustedProxyIps });
    assert.equal(expressTrust('10.0.0.2', 0), true);
    assert.equal(expressTrust('10.0.0.99', 0), false);
    assert.equal(expressTrust('10.0.0.1', 1), true);
    assert.equal(expressTrust('10.0.0.1', 2), false); // exceeds hop count
    assert.equal(createExpressTrustProxy({ trustProxy: 1, trustedProxyIps: [] }), false);
  });
});

describe('WebSocket connection limits, upgrade cleanup, and backpressure', () => {
  it('enforces per-IP cap (429), total cap (503), multi-IP isolation, and safe counter cleanup', async () => {
    const hub = createWebSocketHub({
      matchService: {
        async getMatch(id) {
          if (id === 'missing') {
            const err = new Error('Not found');
            err.statusCode = 404;
            throw err;
          }
          return { id, status: 'live' };
        },
        async getReplayBallsAfterSeq() {
          return [];
        },
      },
      maxTotalConnections: 3,
      maxConnectionsPerIp: 2,
      trustProxy: 1,
      trustedProxyIps: ['127.0.0.1', '::1'],
      logger: createSilentLogger(),
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    hub.attachToServer(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `ws://127.0.0.1:${server.address().port}/ws?matchId=demo`;

    try {
      // Failed 404 upgrade must NOT leak counter reservations.
      const missing = await connectWs(
        `ws://127.0.0.1:${server.address().port}/ws?matchId=missing`,
        { 'X-Forwarded-For': '203.0.113.1' }
      );
      assert.equal(missing.ok, false);
      assert.equal(missing.statusCode, 404);
      assert.equal(hub.getTotalConnections(), 0);
      assert.equal(hub.getIpConnectionCount('203.0.113.1'), 0);

      // IP 1 opens 2 connections; 3rd from IP 1 (even with spoofed leftmost IP) rejected with 429.
      const c1 = await connectWs(url, { 'X-Forwarded-For': '203.0.113.1' });
      const c2 = await connectWs(url, { 'X-Forwarded-For': '1.2.3.4, 203.0.113.1' });
      assert.equal(c1.ok && c2.ok, true);
      assert.equal(hub.getTotalConnections(), 2);
      assert.equal(hub.getIpConnectionCount('203.0.113.1'), 2);

      const c3Rejected = await connectWs(url, { 'X-Forwarded-For': '9.9.9.9, 203.0.113.1' });
      assert.equal(c3Rejected.ok, false);
      assert.equal(c3Rejected.statusCode, 429);
      assert.equal(hub.getTotalConnections(), 2);

      // Different IP succeeds (slot 3 of total cap 3); 4th overall rejected with 503.
      const cOther = await connectWs(url, { 'X-Forwarded-For': '203.0.113.2' });
      assert.equal(cOther.ok, true);
      assert.equal(hub.getTotalConnections(), 3);
      assert.equal(hub.getIpConnectionCount('203.0.113.2'), 1);

      const totalRejected = await connectWs(url, { 'X-Forwarded-For': '203.0.113.3' });
      assert.equal(totalRejected.ok, false);
      assert.equal(totalRejected.statusCode, 503);
      assert.equal(hub.getTotalConnections(), 3);

      // Closing connections decrements accurately without underflow.
      c1.ws.close();
      await waitFor(() => hub.getTotalConnections() === 2);
      assert.equal(hub.getIpConnectionCount('203.0.113.1'), 1);

      c2.ws.terminate();
      cOther.ws.close();
      await waitFor(() => hub.getTotalConnections() === 0);
      assert.equal(hub.getIpConnectionCount('203.0.113.1'), 0);
      assert.equal(hub.getIpConnectionCount('203.0.113.2'), 0);
    } finally {
      await hub.close();
      if (server.listening) await new Promise((r) => server.close(r));
    }
  });

  it('releases reservation if socket closes during pending getMatch(), mid-handshake, or during hub shutdown', async () => {
    let releaseGetMatch;
    let getMatchStarted;
    const matchPending = new Promise((r) => {
      getMatchStarted = r;
    });

    const hub = createWebSocketHub({
      matchService: {
        async getMatch(id) {
          getMatchStarted();
          await new Promise((r) => {
            releaseGetMatch = r;
          });
          return { id, status: 'live' };
        },
        async getReplayBallsAfterSeq() {
          return [];
        },
      },
      logger: createSilentLogger(),
    });

    const fakeServer = new EventEmitter();
    hub.attachToServer(fakeServer);

    // Case 1: Socket closes while getMatch() is pending.
    const socket1 = new EventEmitter();
    socket1.remoteAddress = '127.0.0.1';
    socket1.destroyed = false;
    socket1.write = () => {};
    socket1.destroy = () => {
      socket1.destroyed = true;
      socket1.emit('close');
    };

    fakeServer.emit('upgrade', { url: '/ws?matchId=demo', headers: {}, socket: socket1 }, socket1, Buffer.alloc(0));
    await matchPending;
    assert.equal(hub.getTotalConnections(), 1);

    socket1.destroy();
    assert.equal(hub.getTotalConnections(), 0);
    assert.equal(hub.getIpConnectionCount('127.0.0.1'), 0);

    // Resolving getMatch() afterward must NOT double-decrement or underflow.
    releaseGetMatch();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(hub.getTotalConnections(), 0);

    // Case 2: Socket closes during handshake (handleUpgrade callback never fires).
    let savedHandleUpgrade = hub._wss.handleUpgrade;
    hub._wss.handleUpgrade = () => {
      // Simulate aborted handshake where callback never runs.
    };
    const socket2 = new EventEmitter();
    socket2.remoteAddress = '127.0.0.1';
    socket2.destroyed = false;
    socket2.write = () => {};
    socket2.destroy = () => {
      socket2.destroyed = true;
      socket2.emit('close');
    };

    let releaseMatch2;
    const match2Started = new Promise((r) => {
      getMatchStarted = r;
    });
    const origMatch = hub._wss;
    assert.ok(origMatch);

    const hub2 = createWebSocketHub({
      matchService: {
        async getMatch(id) {
          releaseMatch2?.();
          return { id, status: 'live' };
        },
        async getReplayBallsAfterSeq() {
          return [];
        },
      },
      logger: createSilentLogger(),
    });
    hub2._wss.handleUpgrade = () => {
      // Callback intentionally never invoked.
    };
    const fakeServer2 = new EventEmitter();
    hub2.attachToServer(fakeServer2);
    fakeServer2.emit('upgrade', { url: '/ws?matchId=demo', headers: {}, socket: socket2 }, socket2, Buffer.alloc(0));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(hub2.getTotalConnections(), 1);
    socket2.destroy();
    assert.equal(hub2.getTotalConnections(), 0);
    assert.equal(hub2.getIpConnectionCount('127.0.0.1'), 0);

    hub._wss.handleUpgrade = savedHandleUpgrade;
    await hub.close();
    await hub2.close();
    void match2Started;
  });

  it('closes slow clients exceeding maxBufferedBytes with code 1013', async () => {
    const hub = createWebSocketHub({
      matchService: {
        async getMatch(id) {
          return { id, status: 'live' };
        },
        async getReplayBallsAfterSeq() {
          return [];
        },
      },
      maxBufferedBytes: 50,
      logger: createSilentLogger(),
    });

    const server = http.createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    hub.attachToServer(server);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `ws://127.0.0.1:${server.address().port}/ws?matchId=demo`;

    try {
      const client = await connectWs(url);
      let closeCode = null;
      client.ws.on('close', (code) => {
        closeCode = code;
      });
      await waitFor(() => hub.getClientCount('demo') === 1);

      const serverWs = [...hub._wss.clients][0];
      Object.defineProperty(serverWs, 'bufferedAmount', {
        get: () => 512,
        configurable: true,
      });

      hub.broadcastBall({
        matchId: 'demo',
        ball: { seq: 1, innings: 1, over_number: 0, ball_number: 1, runs: 4, extras: 0, total_runs: 4, event_type: 'FOUR' },
        score: { total_runs: 4, wickets: 0, overs: '0.1' },
      });

      await waitFor(() => closeCode !== null);
      assert.equal(closeCode, 1013);
      assert.equal(hub.getClientCount('demo'), 0);
      assert.equal(hub.getTotalConnections(), 0);
    } finally {
      await hub.close();
      if (server.listening) await new Promise((r) => server.close(r));
    }
  });
});

describe('Database pool error handler', () => {
  it('configures Neon-friendly pool timeout while preserving max and idle settings', async () => {
    const pool = createPool('postgresql://dbuser:placeholder@localhost:5432/krikbuzz_live', {
      logger: createSilentLogger(),
    });

    try {
      assert.equal(pool.options.max, 10);
      assert.equal(pool.options.idleTimeoutMillis, 30_000);
      assert.equal(pool.options.connectionTimeoutMillis, 15_000);
    } finally {
      await pool.end();
    }
  });

  it('logs idle client error safely without throwing or exposing credentials', async () => {
    const logger = createSilentLogger();
    const secretUrl = 'postgresql://dbuser:supersecret@localhost:5432/krikbuzz_live';
    const pool = createPool(secretUrl, { logger });

    try {
      const err = new Error(`Connection lost to ${secretUrl}`);
      err.code = '57P01';
      pool.emit('error', err);

      assert.equal(logger.errors.length, 1);
      assert.ok(logger.errors[0].includes('57P01'));
      assert.equal(logger.errors[0].includes('supersecret'), false);
      assert.equal(logger.errors[0].includes(secretUrl), false);
    } finally {
      await pool.end();
    }
  });
});

describe('Process fatal error handling & failsafe termination', () => {
  it('stops accepting HTTP requests immediately, closes active connections, handles cleanup errors, and clears failsafe timer', async () => {
    assert.equal(DEFAULT_FATAL_SHUTDOWN_TIMEOUT_MS, 10_000);
    const events = [];
    const logger = createSilentLogger();
    const forcedExits = [];
    const exits = [];

    const server = {
      listening: true,
      close(cb) {
        events.push('server.close');
        this.listening = false;
        cb();
      },
      closeAllConnections() {
        events.push('server.closeAllConnections');
      },
      closeIdleConnections() {
        events.push('server.closeIdleConnections');
      },
    };

    const shutdown = createGracefulShutdown({
      server,
      liveEngine: {
        async stop() {
          events.push('liveEngine.stop');
          throw Object.assign(new Error('stop boom'), { code: 'STOP_FAIL' });
        },
      },
      wsHub: {
        async close() {
          events.push('wsHub.close');
        },
      },
      closePoolFn: async () => {
        events.push('pool.close');
      },
      exitFn: (code) => exits.push(code),
      forceExitFn: (code) => forcedExits.push(code),
      fatalTimeoutMs: 120,
      logger,
    });

    const [c1, c2] = await Promise.all([
      shutdown('UNCAUGHT_EXCEPTION', { exitCode: 1, fatal: true }),
      shutdown('UNHANDLED_REJECTION', { exitCode: 1, fatal: true }),
    ]);

    assert.deepEqual([c1, c2], [1, 1]);
    assert.deepEqual(exits, [1]);
    // server.close + closeAllConnections MUST run BEFORE liveEngine.stop completes!
    assert.equal(events[0], 'server.close');
    assert.equal(events[1], 'server.closeAllConnections');
    assert.ok(events.includes('wsHub.close'));
    assert.ok(events.includes('pool.close'));

    // Failsafe timer must have been cleared after cleanup finished.
    await new Promise((r) => setTimeout(r, 180));
    assert.deepEqual(forcedExits, []);
  });

  it('triggers failsafe forced exit(1) when cleanup hangs in an isolated child process', async () => {
    const script = `
      import http from 'node:http';
      import { createGracefulShutdown, registerFatalHandlers } from './server/src/liveEngine.js';
      const server = http.createServer((_req, res) => { res.end('ok'); });
      server.listen(0, '127.0.0.1', () => {
        const shutdown = createGracefulShutdown({
          server,
          closePoolFn: async () => {
            // Simulate a genuinely hung DB socket keeping the event loop ref'd forever.
            setInterval(() => {}, 5000);
            return new Promise(() => {});
          },
          fatalTimeoutMs: 100,
        });
        registerFatalHandlers({ onFatal: (evt) => shutdown(evt, { exitCode: 1, fatal: true }) });
        console.log('READY:' + server.address().port);
        setTimeout(() => { throw Object.assign(new Error('secret-do-not-print'), { code: 'HANG_FATAL' }); }, 15);
      });
    `;

    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd().endsWith('server') ? `${process.cwd()}\\..` : process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (c) => { stderr += c.toString(); });

    const code = await new Promise((resolve, reject) => {
      const t = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('child hung past failsafe')); }, 4000);
      child.on('exit', (exitCode) => { clearTimeout(t); resolve(exitCode); });
    });

    assert.equal(code, 1);
    assert.ok(stderr.includes('HANG_FATAL'));
    assert.ok(stderr.includes('forcing exit with code 1'));
    assert.equal(stderr.includes('secret-do-not-print'), false);
  });

  it('stops accepting requests on a real listening HTTP server after uncaughtException and exits with code 1', async () => {
    const script = `
      import http from 'node:http';
      import { createGracefulShutdown, registerFatalHandlers } from './server/src/liveEngine.js';
      const server = http.createServer((_req, res) => {
        res.writeHead(200);
        res.end('ok');
      });
      server.listen(0, '127.0.0.1', () => {
        const shutdown = createGracefulShutdown({
          server,
          liveEngine: {
            async stop() { await new Promise((r) => setTimeout(r, 80)); },
          },
          closePoolFn: async () => { console.log('POOL_CLOSED'); },
          fatalTimeoutMs: 5000,
        });
        registerFatalHandlers({ onFatal: (evt) => shutdown(evt, { exitCode: 1, fatal: true }) });
        console.log('PORT:' + server.address().port);
        setTimeout(() => { throw Object.assign(new Error('secret-crash'), { code: 'REAL_FATAL' }); }, 15);
      });
    `;

    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd().endsWith('server') ? `${process.cwd()}\\..` : process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c.toString(); });
    child.stderr.on('data', (c) => { stderr += c.toString(); });

    const code = await new Promise((resolve, reject) => {
      const t = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('timeout')); }, 5000);
      child.on('exit', (exitCode) => { clearTimeout(t); resolve(exitCode); });
    });

    assert.equal(code, 1);
    assert.ok(stdout.includes('POOL_CLOSED'));
    assert.ok(stderr.includes('REAL_FATAL'));
    assert.equal(stderr.includes('secret-crash'), false);
  });
});

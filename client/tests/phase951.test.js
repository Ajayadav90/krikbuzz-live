import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_SRC = path.resolve(__dirname, '../src');

/**
 * Minimal deterministic React hook runtime with StrictMode updater double-invocation
 * checks so tests execute the real client/src hooks & AuthContext without adding deps.
 */
function createReactHarness({ strictDoubleInvokeUpdaters = false } = {}) {
  let states = [];
  let refs = [];
  let effects = [];
  let memos = [];
  let callbacks = [];
  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;
  let memoIdx = 0;
  let cbIdx = 0;
  let currentComponent = null;
  let currentProps = null;
  let currentResult = null;
  let insideUpdater = false;
  let nestedStateCallsInsideUpdater = 0;
  let dirty = false;

  const contexts = new Map();

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) {
      return true;
    }
    return prev.some((val, i) => !Object.is(val, next[i]));
  }

  function makeSetter(slot) {
    return (valueOrFn) => {
      if (insideUpdater) {
        nestedStateCallsInsideUpdater += 1;
      }
      const prev = states[slot];
      let next;
      if (typeof valueOrFn === 'function') {
        insideUpdater = true;
        try {
          if (strictDoubleInvokeUpdaters) {
            valueOrFn(prev);
          }
          next = valueOrFn(prev);
        } finally {
          insideUpdater = false;
        }
      } else {
        next = valueOrFn;
      }
      if (!Object.is(prev, next)) {
        states[slot] = next;
        dirty = true;
      }
    };
  }

  const react = {
    createContext(defaultValue) {
      const ctx = {
        _value: defaultValue,
        Provider({ value, children }) {
          contexts.set(ctx, value);
          return typeof children === 'function' ? children() : children;
        },
      };
      return ctx;
    },
    useContext(ctx) {
      return contexts.has(ctx) ? contexts.get(ctx) : ctx._value;
    },
    useState(initial) {
      const slot = stateIdx++;
      if (slot >= states.length) {
        states[slot] = typeof initial === 'function' ? initial() : initial;
      }
      return [states[slot], makeSetter(slot)];
    },
    useRef(initial) {
      const slot = refIdx++;
      if (slot >= refs.length) {
        refs[slot] = { current: initial };
      }
      return refs[slot];
    },
    useMemo(factory, deps) {
      const slot = memoIdx++;
      const prev = memos[slot];
      if (!prev || depsChanged(prev.deps, deps)) {
        memos[slot] = { value: factory(), deps };
      }
      return memos[slot].value;
    },
    useCallback(fn, deps) {
      const slot = cbIdx++;
      const prev = callbacks[slot];
      if (!prev || depsChanged(prev.deps, deps)) {
        callbacks[slot] = { fn, deps };
      }
      return callbacks[slot].fn;
    },
    useEffect(fn, deps) {
      const slot = effectIdx++;
      const prev = effects[slot];
      if (!prev || depsChanged(prev.deps, deps)) {
        effects[slot] = { fn, deps, cleanup: prev?.cleanup ?? null, pending: true };
      }
    },
  };

  function flushEffects() {
    for (let i = 0; i < effects.length; i += 1) {
      const effect = effects[i];
      if (effect && effect.pending) {
        effect.pending = false;
        if (typeof effect.cleanup === 'function') {
          effect.cleanup();
        }
        const cleanup = effect.fn();
        effect.cleanup = typeof cleanup === 'function' ? cleanup : null;
      }
    }
  }

  function render(component, props = currentProps) {
    currentComponent = component;
    currentProps = props;
    let passes = 0;
    do {
      dirty = false;
      stateIdx = 0;
      refIdx = 0;
      effectIdx = 0;
      memoIdx = 0;
      cbIdx = 0;
      currentResult = currentComponent(currentProps);
      flushEffects();
      passes += 1;
    } while (dirty && passes < 15);
    return currentResult;
  }

  function flush() {
    return render(currentComponent, currentProps);
  }

  function unmount() {
    for (const effect of effects) {
      if (effect && typeof effect.cleanup === 'function') {
        effect.cleanup();
        effect.cleanup = null;
      }
    }
  }

  return {
    react,
    render,
    flush,
    unmount,
    get result() {
      return currentResult;
    },
    get nestedStateCallsInsideUpdater() {
      return nestedStateCallsInsideUpdater;
    },
  };
}

function makeJwt(payload) {
  const encode = (obj) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig`;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        const lower = name.toLowerCase();
        if (lower === 'content-type') return 'application/json';
        for (const [k, v] of Object.entries(headers)) {
          if (k.toLowerCase() === lower) return v;
        }
        return null;
      },
    },
    async json() {
      return body;
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

let testModuleId = 0;

async function loadClientModule(entryPath, { react, jsxRuntime } = {}) {
  const plugins = [
    {
      name: 'stub-react',
      setup(build) {
        build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub' }));
        build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
          path: 'react/jsx-runtime',
          namespace: 'stub',
        }));
        build.onLoad({ filter: /^react$/, namespace: 'stub' }, () => ({
          contents: `
            const r = globalThis.__TEST_REACT__;
            export const createContext = r.createContext;
            export const useContext = r.useContext;
            export const useState = r.useState;
            export const useRef = r.useRef;
            export const useMemo = r.useMemo;
            export const useCallback = r.useCallback;
            export const useEffect = r.useEffect;
            export default r;
          `,
          loader: 'js',
        }));
        build.onLoad({ filter: /^react\/jsx-runtime$/, namespace: 'stub' }, () => ({
          contents: `
            export function jsx(type, props) {
              return typeof type === 'function' ? type(props) : { type, props };
            }
            export const jsxs = jsx;
            export const Fragment = Symbol('Fragment');
          `,
          loader: 'js',
        }));
      },
    },
  ];

  const result = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    define: {
      'import.meta.env': JSON.stringify({
        VITE_API_BASE_URL: '',
        VITE_WS_URL: 'ws://localhost:5000',
        DEV: false,
        PROD: true,
      }),
    },
    plugins,
  });

  globalThis.__TEST_REACT__ = react ?? jsxRuntime;
  const code = result.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  // Each test has its own hook runtime; do not reuse a cached bundled module.
  return import(dataUrl + `#${++testModuleId}`);
}

function createFakeTimers() {
  let nextId = 1;
  const intervals = new Map();
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;

  globalThis.setInterval = (fn, ms) => {
    const id = nextId++;
    intervals.set(id, { fn, ms });
    return id;
  };
  globalThis.clearInterval = (id) => {
    intervals.delete(id);
  };

  return {
    tickAll() {
      for (const entry of [...intervals.values()]) {
        entry.fn();
      }
    },
    restore() {
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
      intervals.clear();
    },
  };
}

describe('Phase 9.5.1 regression tests', () => {
  it('AuthContext preserves token B when an older request with token A returns 401', async () => {
    const harness = createReactHarness();
    const storageMap = new Map();
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;

    globalThis.window = {
      location: { protocol: 'https:', host: 'app.example.com' },
      localStorage: {
        getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
        setItem: (k, v) => storageMap.set(k, v),
        removeItem: (k) => storageMap.delete(k),
      },
    };

    const exp = Math.floor(Date.now() / 1000) + 3600;
    const tokenA = makeJwt({ sub: 'user-a', email: 'a@example.com', role: 'user', exp });
    const tokenB = makeJwt({ sub: 'user-b', email: 'b@example.com', role: 'user', exp });

    const combined = await esbuild.build({
      stdin: {
        contents: `
          export { AuthProvider, useAuth } from './context/AuthContext.jsx';
          export { apiGet } from './lib/apiClient.js';
        `,
        resolveDir: CLIENT_SRC,
        loader: 'js',
      },
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      define: {
        'import.meta.env': JSON.stringify({ VITE_API_BASE_URL: '', VITE_WS_URL: 'ws://localhost:5000', DEV: false, PROD: true }),
      },
      plugins: [
        {
          name: 'stub-react',
          setup(build) {
            build.onResolve({ filter: /^react$/ }, () => ({ path: 'react', namespace: 'stub' }));
            build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: 'react/jsx-runtime', namespace: 'stub' }));
            build.onLoad({ filter: /^react$/, namespace: 'stub' }, () => ({
              contents: `const r = globalThis.__TEST_REACT__; export const { createContext, useContext, useState, useRef, useMemo, useCallback, useEffect } = r; export default r;`,
              loader: 'js',
            }));
            build.onLoad({ filter: /^react\/jsx-runtime$/, namespace: 'stub' }, () => ({
              contents: `export function jsx(type, props) { return typeof type === 'function' ? type(props) : { type, props }; } export const jsxs = jsx; export const Fragment = Symbol('Fragment');`,
              loader: 'js',
            }));
          },
        },
      ],
    });
    globalThis.__TEST_REACT__ = harness.react;
    const shared = await import(
      `data:text/javascript;base64,${Buffer.from(combined.outputFiles[0].text, 'utf8').toString('base64')}`
    );

    const requestADeferred = deferred();
    const seenAuthHeaders = [];
    let loginCall = 0;

    globalThis.fetch = (url, options = {}) => {
      if (String(url).endsWith('/api/auth/login')) {
        loginCall += 1;
        if (loginCall === 1) {
          return Promise.resolve(
            jsonResponse({
              token: tokenA,
              user: { id: 'user-a', name: 'Alice', email: 'a@example.com', role: 'user' },
            })
          );
        }
        return Promise.resolve(
          jsonResponse({
            token: tokenB,
            user: { id: 'user-b', name: 'Bob', email: 'b@example.com', role: 'user' },
          })
        );
      }
      seenAuthHeaders.push(options.headers?.Authorization);
      return requestADeferred.promise;
    };

    try {
      let authCtx = null;
      const Consumer = () => {
        authCtx = shared.useAuth();
        return authCtx;
      };
      const Root = () => shared.AuthProvider({ children: Consumer });

      harness.render(Root);
      await authCtx.login({ email: 'a@example.com', password: 'password123' });
      harness.flush();
      assert.equal(authCtx.token, tokenA);

      // Start request authenticated with token A.
      const pendingA = shared.apiGet('/api/matches/demo/predictions/me', { auth: true });
      assert.equal(seenAuthHeaders[0], `Bearer ${tokenA}`);

      // Authenticate with token B before request A settles.
      await authCtx.login({ email: 'b@example.com', password: 'password123' });
      harness.flush();
      assert.equal(authCtx.token, tokenB);

      // Now request A fails with 401.
      requestADeferred.resolve(
        jsonResponse(
          { error: { code: 'UNAUTHORIZED', message: 'Token expired' } },
          { status: 401 }
        )
      );
      await assert.rejects(() => pendingA, (err) => err.status === 401);
      harness.flush();

      // Token B and Bob's session MUST remain intact.
      assert.equal(authCtx.isAuthenticated, true);
      assert.equal(authCtx.token, tokenB);
      assert.equal(authCtx.user.id, 'user-b');
      assert.equal(authCtx.sessionNotice, null);
      assert.match(storageMap.get('krikbuzz_auth') || '', /user-b/);

      // A 401 belonging to the currently active token B MUST still clear session B.
      const pendingB = shared.apiGet('/api/matches/demo/predictions/me', { auth: true });
      await assert.rejects(() => pendingB, (err) => err.status === 401);
      harness.flush();
      assert.equal(authCtx.isAuthenticated, false);
      assert.equal(authCtx.token, null);
      assert.equal(authCtx.sessionNotice, 'Your session expired. Please sign in again.');
    } finally {
      harness.unmount();
      globalThis.window = originalWindow;
      globalThis.fetch = originalFetch;
    }
  });

  it('useChat clears rate-limit error at cooldown 0 and preserves unrelated errors', async () => {
    const harness = createReactHarness({ strictDoubleInvokeUpdaters: true });
    const timers = createFakeTimers();
    const originalFetch = globalThis.fetch;

    let chatMode = 'rate_limit';
    globalThis.fetch = (url, options = {}) => {
      if ((options.method || 'GET') === 'GET') {
        return Promise.resolve(jsonResponse({ matchId: 'demo', messages: [] }));
      }
      if (chatMode === 'rate_limit') {
        return Promise.resolve(
          jsonResponse(
            { error: { code: 'RATE_LIMITED', message: 'Too fast' } },
            { status: 429, headers: { 'Retry-After': '2' } }
          )
        );
      }
      return Promise.resolve(
        jsonResponse(
          { error: { code: 'MODERATION_REJECTED', message: 'Rejected' } },
          { status: 422 }
        )
      );
    };

    try {
      const mod = await loadClientModule(path.join(CLIENT_SRC, 'hooks/useChat.js'), {
        react: harness.react,
      });

      let state = harness.render(() =>
        mod.useChat({ matchId: 'demo', isAuthenticated: true })
      );
      await Promise.resolve();
      state = harness.flush();

      await state.sendMessage('Hello!');
      state = harness.flush();
      assert.equal(state.sendErrorKind, 'rate_limit');
      assert.equal(state.cooldownSeconds, 2);
      assert.match(state.sendError, /2s/);

      timers.tickAll();
      state = harness.flush();
      assert.equal(state.cooldownSeconds, 1);
      assert.equal(state.sendErrorKind, 'rate_limit');

      timers.tickAll();
      state = harness.flush();
      assert.equal(state.cooldownSeconds, 0);
      assert.equal(state.sendErrorKind, null);
      assert.equal(state.sendError, '');
      assert.equal(harness.nestedStateCallsInsideUpdater, 0);

      // Unrelated moderation error must NOT be cleared by cooldown reset.
      chatMode = 'moderation';
      await state.sendMessage('Edited message');
      state = harness.flush();
      assert.equal(state.sendErrorKind, 'moderation');
      assert.notEqual(state.sendError, '');
      assert.equal(state.cooldownSeconds, 0);
    } finally {
      timers.restore();
      harness.unmount();
      globalThis.fetch = originalFetch;
    }
  });

  it('useAiAssistant avoids updater side effects and ignores stale answers after matchId change', async () => {
    const harness = createReactHarness({ strictDoubleInvokeUpdaters: true });
    const timers = createFakeTimers();
    const originalFetch = globalThis.fetch;

    const askA = deferred();
    let postCount = 0;

    globalThis.fetch = (url, options = {}) => {
      if ((options.method || 'GET') === 'GET') {
        return Promise.resolve(jsonResponse({ innings: 1, summary: 'Summary text' }));
      }
      postCount += 1;
      if (postCount === 1) {
        return askA.promise;
      }
      if (postCount === 2) {
        return Promise.resolve(jsonResponse({ answer: 'Match B answer' }));
      }
      return Promise.resolve(
        jsonResponse(
          { error: { code: 'RATE_LIMITED', message: 'Slow down' } },
          { status: 429, headers: { 'Retry-After': '1' } }
        )
      );
    };

    try {
      const mod = await loadClientModule(path.join(CLIENT_SRC, 'hooks/useAiAssistant.js'), {
        react: harness.react,
      });

      let props = { matchId: 'match-a' };
      const renderHook = () => mod.useAiAssistant(props);

      let state = harness.render(renderHook);
      await Promise.resolve();
      state = harness.flush();

      // Start question for match-a and leave it pending.
      const pendingAskA = state.askQuestion('Score in match A?');
      state = harness.flush();
      assert.equal(state.isAsking, true);

      // Switch to match-b while match-a request is still in flight.
      props = { matchId: 'match-b' };
      state = harness.flush();
      assert.equal(state.isAsking, false);
      assert.deepEqual(state.qaHistory, []);

      // Ask and finish a question in match-b first.
      await state.askQuestion('Score in match B?');
      state = harness.flush();
      assert.equal(state.qaHistory.length, 1);
      assert.equal(state.qaHistory[0].answer, 'Match B answer');

      // Now match-a resolves late — must be completely ignored.
      askA.resolve(jsonResponse({ answer: 'Stale match A answer' }));
      const outcomeA = await pendingAskA;
      state = harness.flush();
      assert.equal(outcomeA.ok, false);
      assert.equal(state.qaHistory.length, 1);
      assert.equal(state.qaHistory[0].answer, 'Match B answer');

      // Verify rate-limit cooldown clearing does NOT call nested setState inside updater.
      await state.askQuestion('Trigger 429');
      state = harness.flush();
      assert.equal(state.askErrorKind, 'rate_limit');
      assert.equal(state.cooldownSeconds, 1);

      timers.tickAll();
      state = harness.flush();
      assert.equal(state.cooldownSeconds, 0);
      assert.equal(state.askErrorKind, null);
      assert.equal(state.askError, '');
      assert.equal(harness.nestedStateCallsInsideUpdater, 0);
    } finally {
      timers.restore();
      harness.unmount();
      globalThis.fetch = originalFetch;
    }
  });

  it('usePredictions guards overlapping leaderboard and personal-prediction refreshes independently', async () => {
    const harness = createReactHarness();
    const originalFetch = globalThis.fetch;

    const lbQueue = [deferred(), deferred()];
    const predQueue = [deferred(), deferred()];
    let lbCall = 0;
    let predCall = 0;

    globalThis.fetch = (url) => {
      if (String(url).includes('/leaderboard')) {
        return (lbQueue[lbCall++] ?? { promise: Promise.resolve(jsonResponse({ leaderboard: [] })) }).promise;
      }
      if (String(url).includes('/predictions/me')) {
        return (predQueue[predCall++] ?? { promise: Promise.resolve(jsonResponse({ predictions: [] })) }).promise;
      }
      return Promise.resolve(jsonResponse({}));
    };

    try {
      const mod = await loadClientModule(path.join(CLIENT_SRC, 'hooks/usePredictions.js'), {
        react: harness.react,
      });

      // Initial mount triggers lbQueue[0] and predQueue[0].
      let state = harness.render(() =>
        mod.usePredictions({ matchId: 'demo', isAuthenticated: true })
      );

      // Start overlapping newer refreshes: lbQueue[1] and predQueue[1].
      const lbNew = state.refreshLeaderboard();
      const predNew = state.refreshMyPredictions();

      // Resolve NEW leaderboard FIRST, then OLD leaderboard.
      lbQueue[1].resolve(
        jsonResponse({ leaderboard: [{ user_id: 'u-new', name: 'New', total_points: 20, rank: 1 }] })
      );
      await lbNew;
      state = harness.flush();
      assert.equal(state.leaderboard[0].user_id, 'u-new');

      lbQueue[0].resolve(
        jsonResponse({ leaderboard: [{ user_id: 'u-old', name: 'Old', total_points: 10, rank: 1 }] })
      );
      await Promise.resolve();
      await Promise.resolve();
      state = harness.flush();
      assert.equal(state.leaderboard[0].user_id, 'u-new');

      // Personal predictions request MUST remain unaffected by leaderboard refreshes.
      predQueue[1].resolve(
        jsonResponse({ predictions: [{ id: 'p-new', innings: 1, over_number: 2, bucket: '6-10' }] })
      );
      await predNew;
      state = harness.flush();
      assert.equal(state.myPredictions[0].id, 'p-new');

      // Resolve OLD personal predictions late — must NOT overwrite newer data.
      predQueue[0].resolve(
        jsonResponse({ predictions: [{ id: 'p-old', innings: 1, over_number: 1, bucket: '0-5' }] })
      );
      await Promise.resolve();
      await Promise.resolve();
      state = harness.flush();
      assert.equal(state.myPredictions[0].id, 'p-new');
    } finally {
      harness.unmount();
      globalThis.fetch = originalFetch;
    }
  });
});

describe('Unified prediction hook', () => {
  it('submits both choices once and refreshes combined (not official-only) data on a leaderboard notification', async () => {
    const harness = createReactHarness();
    const originalFetch = globalThis.fetch;
    const calls = [];
    let total = 0;
    globalThis.fetch = async (url, options = {}) => {
      const pathname = String(url);
      calls.push([pathname, options.method, options.body]);
      if (pathname.endsWith('/combined-leaderboard')) return jsonResponse({ leaderboard:[{ total_points:total,run_points: Math.min(total,10),event_points:Math.max(0,total-10) }] });
      if (pathname.endsWith('/combined-predictions/me')) return jsonResponse({ roundNumber:2,predictions:[{ id:'r' }],eventPredictions:[{ id:'e' }] });
      if (pathname.endsWith('/combined-predictions') && options.method === 'POST') return jsonResponse({ prediction:{ id:'r' },eventPrediction:{ id:'e' } });
      throw new Error('Unexpected legacy-only request: '+pathname);
    };
    try {
      const mod = await loadClientModule(path.join(CLIENT_SRC, 'hooks/usePredictions.js'), { react:harness.react });
      let state = harness.render(() => mod.usePredictions({ matchId:'demo',isAuthenticated:true,userId:'fan',combined:true }));
      const payload = { innings:1,over:0,bucket:'6-10',roundNumber:2,event:'SIX' };
      const result = await state.submitPrediction(payload);
      assert.equal(result.ok,true);
      state = harness.flush();
      assert.equal(state.historyReady,true);
      assert.equal(state.historyRound,2);
      assert.equal(state.myEventPredictions[0].id,'e');
      const posts = calls.filter(([,method])=>method==='POST');
      assert.equal(posts.length,1);
      assert.deepEqual(JSON.parse(posts[0][2]),payload);
      total = 15;
      state.applyLeaderboardEvent({ leaderboard:[{ total_points:10 }], innings:1, over:0, actualRuns:6, actualBucket:'6-10' });
      // The live message carries only official points. Fetch must select combined endpoint.
      await state.refreshLeaderboard();
      state = harness.flush();
      assert.equal(state.leaderboard[0].total_points,15);
      assert.ok(calls.every(([url])=>url.includes('/combined-')));
    } finally {
      harness.unmount();
      globalThis.fetch = originalFetch;
    }
  });
});

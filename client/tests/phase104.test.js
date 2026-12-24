import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLIENT_SRC = path.resolve(__dirname, '../src');

async function loadComponent(relativePath, { stubReact } = {}) {
  const entry = path.join(CLIENT_SRC, relativePath);
  const plugins = [
    {
      name: 'real-or-stub-react',
      setup(build) {
        if (stubReact) {
          build.onResolve({ filter: /^react$/ }, () => ({
            path: 'react',
            namespace: 'stub-react',
          }));
          build.onLoad({ filter: /^react$/, namespace: 'stub-react' }, () => ({
            contents: `const r = globalThis.__P104_REACT__; export const { useEffect, useId, useRef, useState } = r; export default r;`,
            loader: 'js',
          }));
          build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
            path: 'react/jsx-runtime',
            namespace: 'stub-jsx',
          }));
          build.onLoad({ filter: /^react\/jsx-runtime$/, namespace: 'stub-jsx' }, () => ({
            contents: `export function jsx(type, props) { return { type, props }; } export const jsxs = jsx; export const Fragment = Symbol('Fragment');`,
            loader: 'js',
          }));
          build.onResolve({ filter: /context\/AuthContext\.jsx$/ }, () => ({
            path: 'auth-context',
            namespace: 'stub-auth',
          }));
          build.onLoad({ filter: /^auth-context$/, namespace: 'stub-auth' }, () => ({
            contents: `export function useAuth() { return { login: async () => {}, signup: async () => {}, sessionNotice: null }; }`,
            loader: 'js',
          }));
        } else {
          build.onResolve({ filter: /^react$/ }, () => ({
            path: 'react',
            namespace: 'real-react',
          }));
          build.onLoad({ filter: /^react$/, namespace: 'real-react' }, () => ({
            contents: `const R = globalThis.__REAL_REACT__; export const { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } = R; export default R;`,
            loader: 'js',
          }));
          build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
            path: 'react/jsx-runtime',
            namespace: 'real-react',
          }));
          build.onLoad({ filter: /^react\/jsx-runtime$/, namespace: 'real-react' }, () => ({
            contents: `export const { jsx, jsxs, Fragment } = globalThis.__REAL_JSX_RUNTIME__;`,
            loader: 'js',
          }));
        }
      },
    },
  ];

  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    plugins,
    define: {
      'import.meta.env': JSON.stringify({
        VITE_API_BASE_URL: '',
        VITE_WS_URL: 'ws://localhost:5000',
        DEV: false,
        PROD: true,
      }),
    },
  });

  if (stubReact) {
    globalThis.__P104_REACT__ = stubReact;
  } else {
    globalThis.__REAL_REACT__ = React;
    globalThis.__REAL_JSX_RUNTIME__ = jsxRuntime;
  }
  const code = result.outputFiles[0].text;
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  );
  return mod.default;
}

function createAuthModalHarness() {
  const states = [];
  const refs = [];
  const effects = [];
  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;
  let idCounter = 0;
  let dirty = false;

  const focusLog = [];
  const dialogEl = {
    open: false,
    showModal() {
      this.open = true;
    },
    close() {
      this.open = false;
    },
  };
  const nameEl = {
    disabled: false,
    focus() {
      focusLog.push('name');
    },
  };
  const emailEl = {
    disabled: false,
    focus() {
      focusLog.push('email');
    },
  };

  function depsChanged(prev, next) {
    if (!prev || !next || prev.length !== next.length) return true;
    return prev.some((v, i) => !Object.is(v, next[i]));
  }

  function assignRefsFromTree(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(assignRefsFromTree);
      return;
    }
    const { type, props } = node;
    if (props?.ref) {
      if (type === 'dialog') props.ref.current = dialogEl;
      if (props.name === 'name') props.ref.current = nameEl;
      if (props.name === 'email') props.ref.current = emailEl;
    }
    if (props?.children) assignRefsFromTree(props.children);
  }

  const react = {
    useId: () => `id-${++idCounter}`,
    useState(initial) {
      const slot = stateIdx++;
      if (slot >= states.length) {
        states[slot] = typeof initial === 'function' ? initial() : initial;
      }
      return [
        states[slot],
        (val) => {
          const next = typeof val === 'function' ? val(states[slot]) : val;
          if (!Object.is(states[slot], next)) {
            states[slot] = next;
            dirty = true;
          }
        },
      ];
    },
    useRef(initial) {
      const slot = refIdx++;
      if (slot >= refs.length) {
        refs[slot] = { current: initial };
      }
      return refs[slot];
    },
    useEffect(fn, deps) {
      const slot = effectIdx++;
      const prev = effects[slot];
      if (!prev || depsChanged(prev.deps, deps)) {
        effects[slot] = { fn, deps, pending: true };
      }
    },
  };

  function render(Component, props) {
    let passes = 0;
    do {
      dirty = false;
      stateIdx = 0;
      refIdx = 0;
      effectIdx = 0;
      idCounter = 0;
      const tree = Component(props);
      // Clear name ref if unmounted in login mode.
      nameEl.mounted = false;
      if (refs[1]) refs[1].current = null;
      assignRefsFromTree(tree);
      for (const eff of effects) {
        if (eff?.pending) {
          eff.pending = false;
          eff.fn();
        }
      }
      passes += 1;
    } while (dirty && passes < 10);
  }

  return { react, render, focusLog, dialogEl };
}

describe('Phase 10.4 accessibility & touch-target polish', () => {
  it('adds visible keyboard focus ring class to PredictionPanel radio cards and >=40px Refresh button', async () => {
    const PredictionPanel = await loadComponent('components/predictions/PredictionPanel.jsx');
    const html = renderToStaticMarkup(
      React.createElement(PredictionPanel, {
        status: 'connected',
        score: null,
        balls: [],
        isAuthenticated: true,
        myPredictions: [],
        predictionsLoading: false,
        predictionsError: '',
        isSubmitting: false,
        submitError: '',
        submitSuccess: '',
      })
    );

    assert.match(html, /has-\[:focus-visible\]:outline-2/);
    assert.match(html, /has-\[:focus-visible\]:outline-emerald-400/);
    assert.match(html, /min-h-\[40px\] min-w-\[40px\][^>]*>Refresh</);
  });

  it('wires aria-controls in MobileTabs to matching panel IDs and desktop-aware tabpanel roles in App.jsx', async () => {
    const MobileTabs = await loadComponent('components/layout/MobileTabs.jsx');
    const html = renderToStaticMarkup(
      React.createElement(MobileTabs, { activeTab: 'predict', onChange: () => {} })
    );

    for (const id of ['live', 'predict', 'chat', 'ai']) {
      assert.match(html, new RegExp(`id="tab-${id}"`));
      assert.match(html, new RegExp(`aria-controls="panel-${id}"`));
    }
    assert.match(html, /role="tablist"/);
    assert.match(html, /role="tab"/);

    const appSource = await readFile(path.join(CLIENT_SRC, 'App.jsx'), 'utf8');
    assert.match(appSource, /matchMedia\('\(min-width: 1024px\)'\)/);
    assert.match(appSource, /role:\s*'tabpanel'/);
    assert.match(appSource, /'aria-labelledby':\s*`tab-\$\{tabId\}`/);
    for (const id of ['live', 'predict', 'chat', 'ai']) {
      assert.match(appSource, new RegExp(`getPanelAriaProps\\('${id}'\\)`));
    }
    assert.match(appSource, /scroll-mt-32[^>]*lg:scroll-mt-20/);
  });

  it('upgrades audited meaningful micro-text from text-slate-500 to text-slate-400 while preserving placeholders', async () => {
    const files = [
      'components/match/ScoreHero.jsx',
      'components/match/BallFeed.jsx',
      'components/chat/ChatPanel.jsx',
      'components/ai/AiAssistantPanel.jsx',
      'App.jsx',
    ];
    for (const rel of files) {
      const content = await readFile(path.join(CLIENT_SRC, rel), 'utf8');
      const nonPlaceholderMatches = content.match(/(?<!placeholder:)text-slate-500/g) ?? [];
      assert.equal(
        nonPlaceholderMatches.length,
        0,
        `Unexpected non-placeholder text-slate-500 in ${rel}`
      );
    }

    const authSource = await readFile(path.join(CLIENT_SRC, 'components/auth/AuthModal.jsx'), 'utf8');
    assert.match(authSource, /placeholder:text-slate-500/);
  });

  it('meets >=40px minimum touch-target classes on audited secondary controls', async () => {
    const ChatPanel = await loadComponent('components/chat/ChatPanel.jsx');
    const LeaderboardCard = await loadComponent('components/predictions/LeaderboardCard.jsx');
    const InningsSummaryCard = await loadComponent('components/ai/InningsSummaryCard.jsx');

    const chatHtml = renderToStaticMarkup(React.createElement(ChatPanel, {}));
    assert.match(chatHtml, /min-h-\[40px\] min-w-\[40px\][^>]*>Refresh</);

    const lbHtml = renderToStaticMarkup(React.createElement(LeaderboardCard, {}));
    assert.match(lbHtml, /min-h-\[40px\] min-w-\[40px\][^>]*>Refresh</);

    const summaryHtml = renderToStaticMarkup(React.createElement(InningsSummaryCard, {}));
    assert.match(summaryHtml, /min-h-\[40px\] min-w-\[44px\][^>]*>Inn 1</);
    assert.match(summaryHtml, /min-h-\[40px\] min-w-\[44px\][^>]*>Inn 2</);
    assert.match(summaryHtml, /min-h-\[40px\] min-w-\[40px\][^>]*>Refresh</);

    const authSource = await readFile(path.join(CLIENT_SRC, 'components/auth/AuthModal.jsx'), 'utf8');
    assert.match(authSource, /aria-label="Close authentication dialog"[^>]*h-10 w-10/);
  });

  it('focuses email input in login mode, name input in signup mode, and avoids stealing focus on re-renders', async () => {
    const harness = createAuthModalHarness();
    const AuthModal = await loadComponent('components/auth/AuthModal.jsx', {
      stubReact: harness.react,
    });

    // Open in login mode -> focuses email once.
    harness.render(AuthModal, { isOpen: true, initialMode: 'login', onClose: () => {} });
    assert.deepEqual(harness.focusLog, ['email']);
    assert.equal(harness.dialogEl.open, true);

    // Unrelated re-render while open -> must NOT steal focus again.
    harness.render(AuthModal, { isOpen: true, initialMode: 'login', onClose: () => {} });
    assert.deepEqual(harness.focusLog, ['email']);

    // Close dialog, then reopen in signup mode -> focuses name once.
    harness.render(AuthModal, { isOpen: false, initialMode: 'login', onClose: () => {} });
    assert.equal(harness.dialogEl.open, false);

    harness.render(AuthModal, { isOpen: true, initialMode: 'signup', onClose: () => {} });
    assert.deepEqual(harness.focusLog, ['email', 'name']);

    // Unrelated re-render while open -> still must NOT steal focus.
    harness.render(AuthModal, { isOpen: true, initialMode: 'signup', onClose: () => {} });
    assert.deepEqual(harness.focusLog, ['email', 'name']);
  });

  it('StatusBanner omits redundant aria-live while preserving alert and status roles', async () => {
    const StatusBanner = await loadComponent('components/ui/StatusBanner.jsx');

    for (const variant of ['loading', 'connecting', 'success', 'empty']) {
      const html = renderToStaticMarkup(
        React.createElement(StatusBanner, { variant, message: variant })
      );
      assert.match(html, /role="status"/);
      assert.doesNotMatch(html, /aria-live=/);
    }

    for (const variant of ['warning', 'offline', 'error']) {
      const html = renderToStaticMarkup(
        React.createElement(StatusBanner, { variant, message: variant })
      );
      assert.match(html, /role="alert"/);
      assert.doesNotMatch(html, /aria-live=/);
    }
  });
});

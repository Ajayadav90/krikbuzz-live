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

async function loadComponent(relativePath) {
  const entry = path.join(CLIENT_SRC, relativePath);
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    plugins: [
      {
        name: 'real-jsx-runtime',
        setup(build) {
          build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
            path: 'react/jsx-runtime',
            namespace: 'real-react',
          }));
          build.onLoad({ filter: /^react\/jsx-runtime$/, namespace: 'real-react' }, () => ({
            contents: `export const { jsx, jsxs, Fragment } = globalThis.__REAL_JSX_RUNTIME__;`,
            loader: 'js',
          }));
        },
      },
    ],
    define: {
      'import.meta.env': JSON.stringify({
        VITE_API_BASE_URL: '',
        VITE_WS_URL: 'ws://localhost:5000',
        DEV: false,
        PROD: true,
      }),
    },
  });
  globalThis.__REAL_JSX_RUNTIME__ = jsxRuntime;
  const code = result.outputFiles[0].text;
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  );
  return mod.default;
}

function makeScore({
  currentInnings = 2,
  inn1 = { total_runs: 120, wickets: 8, overs: '14.2', run_rate: 8.37, extras: 5, total_deliveries: 88 },
  inn2 = { total_runs: 44, wickets: 2, overs: '4.3', run_rate: 9.78, extras: 3, total_deliveries: 28 },
} = {}) {
  return {
    current_innings: currentInnings,
    total_runs: inn1.total_runs + inn2.total_runs,
    wickets: inn1.wickets + inn2.wickets,
    overs: inn2.total_deliveries > 0 ? inn2.overs : inn1.overs,
    run_rate: inn2.total_deliveries > 0 ? inn2.run_rate : inn1.run_rate,
    extras: inn1.extras + inn2.extras,
    innings: {
      1: { innings: 1, ...inn1 },
      2: { innings: 2, ...inn2 },
    },
  };
}

describe('Phase 10.3 scoreboard & status banner polish', () => {
  it('renders 1st Innings summary from authoritative inn1 data during Innings 2 chase', async () => {
    const ScoreHero = await loadComponent('components/match/ScoreHero.jsx');
    const html = renderToStaticMarkup(
      React.createElement(ScoreHero, {
        matchId: 'demo',
        score: makeScore(),
        balls: [
          { seq: 116, innings: 2, over_number: 4, ball_number: 3, runs: 4, extras: 0, total_runs: 4, event_type: 'FOUR' },
          { seq: 115, innings: 2, over_number: 4, ball_number: 2, runs: 0, extras: 0, total_runs: 0, event_type: 'WICKET' },
          { seq: 114, innings: 2, over_number: 4, ball_number: 1, runs: 0, extras: 1, total_runs: 1, event_type: 'WIDE' },
        ],
        status: 'connected',
        lastSeq: 116,
      })
    );

    // 1st innings summary + existing target and runs needed
    assert.match(html, /Hyderabad Hawks/);
    assert.match(html, /Innings complete/);
    assert.match(html, /120\/8/);
    assert.match(html, /\(14\.2 ov\)/);
    assert.match(html, /Target:/);
    assert.match(html, />121</);
    assert.match(html, /need.*77/);

    // Active innings score remains Innings 2 own total
    assert.match(html, /44\/2/);

    // Single matchId mention inside ScoreHero
    const matches = html.match(/>demo</g) ?? [];
    assert.equal(matches.length, 1);

    // Seq metadata is demoted out of the 2-column cricket stats grid
    assert.match(html, /grid-cols-2/);
    assert.match(html, /Seq #116/);
    assert.doesNotMatch(html, /grid-cols-3/);

    // Current-over delivery strip is an accessible list without live noise
    assert.match(html, /<ol[^>]*aria-label="Current over deliveries"/);
    assert.doesNotMatch(html, /aria-live=/);
    assert.match(html, /aria-label="Ball 4\.1: Wide"/);
    assert.match(html, /aria-label="Ball 4\.2: Wicket"/);
    assert.match(html, /aria-label="Ball 4\.3: Four"/);
    assert.match(html, /<span aria-hidden="true">Wd<\/span>/);
    assert.match(html, /<span aria-hidden="true">W<\/span>/);
    assert.match(html, /<span aria-hidden="true">4<\/span>/);
  });

  it('hides 1st Innings summary when inn1 data is missing or incomplete', async () => {
    const ScoreHero = await loadComponent('components/match/ScoreHero.jsx');

    const missingInn1Html = renderToStaticMarkup(
      React.createElement(ScoreHero, {
        matchId: 'demo',
        score: makeScore({
          currentInnings: 2,
          inn1: { total_runs: 0, wickets: 0, overs: '0.0', run_rate: 0, extras: 0, total_deliveries: 0 },
        }),
        balls: [],
        status: 'connected',
        lastSeq: 5,
      })
    );
    assert.match(missingInn1Html, /Score unavailable/);
    assert.doesNotMatch(missingInn1Html, /0\/0/);

    const inn1ActiveHtml = renderToStaticMarkup(
      React.createElement(ScoreHero, {
        matchId: 'demo',
        score: makeScore({
          currentInnings: 1,
          inn1: { total_runs: 50, wickets: 1, overs: '6.0', run_rate: 8.33, extras: 2, total_deliveries: 36 },
          inn2: { total_runs: 0, wickets: 0, overs: '0.0', run_rate: 0, extras: 0, total_deliveries: 0 },
        }),
        balls: [],
        status: 'connected',
        lastSeq: 36,
      })
    );
    assert.match(inn1ActiveHtml, /Batting/);
    assert.doesNotMatch(inn1ActiveHtml, /Innings complete/);
  });

  it('removes redundant matchId from AppHeader while keeping brand identity', async () => {
    const AppHeader = await loadComponent('components/layout/AppHeader.jsx');
    const html = renderToStaticMarkup(
      React.createElement(AppHeader, {
        user: { id: 'u1', name: 'Alex' },
        isAuthenticated: true,
        onOpenAuth: () => {},
        onLogout: () => {},
      })
    );
    assert.match(html, /Krikbuzz Live/);
    assert.match(html, /Alex/);
    assert.match(html, /Sign out/);
    assert.doesNotMatch(html, /Match:/);
    assert.doesNotMatch(html, />demo</);
  });

  it('renders StatusBanner warning variant with warning icon and preserves all existing variants', async () => {
    const StatusBanner = await loadComponent('components/ui/StatusBanner.jsx');

    const warningHtml = renderToStaticMarkup(
      React.createElement(StatusBanner, {
        variant: 'warning',
        title: 'Session expired',
        message: 'Please sign in again.',
        retryLabel: 'Sign in',
        onRetry: () => {},
      })
    );
    assert.match(warningHtml, /role="alert"/);
    assert.match(warningHtml, /border-amber-500/);
    assert.match(warningHtml, /M10\.29 3\.86/);
    assert.doesNotMatch(warningHtml, /M2 8\.8/);

    const offlineHtml = renderToStaticMarkup(
      React.createElement(StatusBanner, {
        variant: 'offline',
        title: 'Offline',
        message: 'Network lost.',
      })
    );
    assert.match(offlineHtml, /role="alert"/);
    assert.match(offlineHtml, /M2 8\.8/);
    assert.doesNotMatch(offlineHtml, /M10\.29 3\.86/);

    for (const variant of ['loading', 'connecting', 'success', 'empty', 'warning', 'offline', 'error']) {
      const rendered = renderToStaticMarkup(
        React.createElement(StatusBanner, { variant, message: `Test ${variant}` })
      );
      assert.match(rendered, new RegExp(`Test ${variant}`));
    }

    const appSource = await readFile(path.join(CLIENT_SRC, 'App.jsx'), 'utf8');
    assert.match(appSource, /variant="warning"\s+title="Session expired"/);
    assert.match(appSource, /variant:\s*'offline'/);
  });
});

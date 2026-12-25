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
        name: 'real-react',
        setup(build) {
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
  globalThis.__REAL_REACT__ = React;
  globalThis.__REAL_JSX_RUNTIME__ = jsxRuntime;
  const code = result.outputFiles[0].text;
  const mod = await import(
    `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
  );
  return mod.default;
}

describe('Phase 12.4.4 discoverability & UX polish', () => {
  it('renders Predict Over and Ask AI quick actions in ScoreHero only when callback is wired', async () => {
    const ScoreHero = await loadComponent('components/match/ScoreHero.jsx');

    const withActions = renderToStaticMarkup(
      React.createElement(ScoreHero, {
        matchId: 'demo',
        score: null,
        balls: [],
        status: 'connected',
        lastSeq: 0,
        onNavigateSection: () => {},
      })
    );
    assert.match(withActions, /Predict Over/);
    assert.match(withActions, /Ask AI/);
    assert.match(withActions, /min-h-\[40px\][^>]*>[\s\S]*Predict Over/);
    assert.match(withActions, /min-h-\[40px\][^>]*>[\s\S]*Ask AI/);

    const withoutActions = renderToStaticMarkup(
      React.createElement(ScoreHero, {
        matchId: 'demo',
        score: null,
        balls: [],
        status: 'connected',
        lastSeq: 0,
      })
    );
    assert.doesNotMatch(withoutActions, /Predict Over/);
    assert.doesNotMatch(withoutActions, /Ask AI/);
  });

  it('shows the active demo round and exactly one pair of navigation actions', async () => {
    const ScoreHero = await loadComponent('components/match/ScoreHero.jsx');
    const html = renderToStaticMarkup(
      React.createElement(ScoreHero, {
        matchId: 'demo', score: null, balls: [], status: 'connected',
        lastSeq: 154, roundNumber: 2, onNavigateSection: () => {},
      })
    );
    assert.match(html, /Demo round 2/);
    assert.equal((html.match(/Predict Over/g) ?? []).length, 1);
    assert.equal((html.match(/Ask AI/g) ?? []).length, 1);
  });

  it('allows the same over in a new round and ignores prior-round prediction rows', async () => {
    const PredictionPanel = await loadComponent('components/predictions/PredictionPanel.jsx');
    const props = {
      status: 'connected', score: null, balls: [], roundNumber: 2,
      isAuthenticated: true, predictionsLoading: false, predictionsError: '',
      isSubmitting: false, submitError: '', submitSuccess: '',
    };
    const old = { id: 'old', round_number: 1, innings: 1, over_number: 0, bucket: '0-5' };
    const current = { ...old, id: 'current', round_number: 2 };
    const fresh = renderToStaticMarkup(React.createElement(PredictionPanel, {
      ...props, myPredictions: [old],
    }));
    assert.match(fresh, /Lock in /);
    assert.doesNotMatch(fresh, /You predicted/);
    assert.match(fresh, /You have not submitted any predictions/);

    const alreadyPredicted = renderToStaticMarkup(React.createElement(PredictionPanel, {
      ...props, myPredictions: [old, current],
    }));
    assert.match(alreadyPredicted, /You predicted/);
    assert.doesNotMatch(alreadyPredicted, /Lock in /);
    assert.equal((alreadyPredicted.match(/Pending/g) ?? []).length, 1);
  });

  it('wires App.jsx quick actions through existing activeTab state with prefers-reduced-motion and removes stale comment', async () => {
    const appSource = await readFile(path.join(CLIENT_SRC, 'App.jsx'), 'utf8');
    assert.match(appSource, /predict:\s*'section-predict'/);
    assert.match(appSource, /ai:\s*'section-ai'/);
    assert.match(appSource, /setActiveTab\(tabId\)/);
    assert.match(appSource, /prefers-reduced-motion:\s*reduce/);
    assert.match(appSource, /prefersReducedMotion \? 'auto' : 'smooth'/);
    assert.match(appSource, /onNavigateSection=\{handleNavigateSection\}/);
    assert.doesNotMatch(appSource, /AI placeholders/);
  });

  it('shows completed-match message in PredictionPanel with no selection or submit controls', async () => {
    const PredictionPanel = await loadComponent('components/predictions/PredictionPanel.jsx');

    const completedAllOutScore = {
      current_innings: 2,
      total_runs: 180,
      wickets: 20,
      overs: '25.0',
      run_rate: 7.2,
      extras: 10,
      innings: {
        1: { innings: 1, total_runs: 100, wickets: 10, overs: '13.0', run_rate: 7.69, extras: 5, total_deliveries: 80 },
        2: { innings: 2, total_runs: 80, wickets: 10, overs: '12.0', run_rate: 6.67, extras: 5, total_deliveries: 74 },
      },
    };
    const completedAllOutBalls = [
      { seq: 154, innings: 2, over_number: 11, ball_number: 6, runs: 0, extras: 0, total_runs: 0, event_type: 'WICKET' },
    ];

    const completedHtml = renderToStaticMarkup(
      React.createElement(PredictionPanel, {
        status: 'connected',
        score: completedAllOutScore,
        balls: completedAllOutBalls,
        isAuthenticated: true,
        myPredictions: [],
        predictionsLoading: false,
        predictionsError: '',
        isSubmitting: false,
        submitError: '',
        submitSuccess: '',
      })
    );
    assert.match(completedHtml, /Match completed — predictions are closed\./);
    assert.match(completedHtml, /id="section-predict"[^>]*scroll-mt-32/);
    assert.doesNotMatch(completedHtml, /type="radio"/);
    assert.doesNotMatch(completedHtml, /Lock in /);

    const waitingHtml = renderToStaticMarkup(
      React.createElement(PredictionPanel, {
        status: 'connecting',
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
    assert.match(waitingHtml, /Waiting for live match state to determine the next eligible over\./);
    assert.doesNotMatch(waitingHtml, /Match completed/);

    const completedTargetScore = {
      current_innings: 2,
      total_runs: 205,
      wickets: 14,
      overs: '24.2',
      run_rate: 8.42,
      extras: 8,
      innings: {
        1: { innings: 1, total_runs: 100, wickets: 10, overs: '13.0', run_rate: 7.69, extras: 4, total_deliveries: 80 },
        2: { innings: 2, total_runs: 105, wickets: 4, overs: '11.2', run_rate: 9.26, extras: 4, total_deliveries: 70 },
      },
    };
    const targetReachedHtml = renderToStaticMarkup(
      React.createElement(PredictionPanel, {
        status: 'connected',
        score: completedTargetScore,
        balls: [
          { seq: 150, innings: 2, over_number: 11, ball_number: 2, runs: 6, extras: 0, total_runs: 6, event_type: 'SIX' },
        ],
        isAuthenticated: false,
        myPredictions: [],
        predictionsLoading: false,
        predictionsError: '',
        isSubmitting: false,
        submitError: '',
        submitSuccess: '',
      })
    );
    assert.match(targetReachedHtml, /Match completed — predictions are closed\./);
    assert.doesNotMatch(targetReachedHtml, /Sign in to submit predictions/);
  });

  it('places interactive Q&A above Innings Summary, preserves draft on summary 503, and uses >=40px quick-prompt targets', async () => {
    const AiAssistantPanel = await loadComponent('components/ai/AiAssistantPanel.jsx');
    const html = renderToStaticMarkup(
      React.createElement(AiAssistantPanel, {
        question: 'Who scored the most boundaries?',
        onQuestionChange: () => {},
        qaHistory: [],
        isAsking: false,
        askError: '',
        askErrorKind: null,
        cooldownSeconds: 0,
        onAsk: () => {},
        onClearAskError: () => {},
        selectedInnings: 1,
        onSelectInnings: () => {},
        summary: '',
        summaryLoading: false,
        summaryError: 'AI innings summary is temporarily unavailable. Please try again shortly.',
        onRefreshSummary: () => {},
      })
    );

    const qaIdx = html.indexOf('Ask About This Match');
    const summaryIdx = html.indexOf('Innings Summary');
    assert.ok(qaIdx > 0 && summaryIdx > 0, 'Both Q&A and Summary headings must render');
    assert.ok(qaIdx < summaryIdx, 'Interactive Q&A must appear before Innings Summary');

    // Draft preserved and composer + Ask AI button remain enabled despite summary outage.
    assert.match(html, /Who scored the most boundaries\?/);
    assert.match(html, /id="section-ai"[^>]*scroll-mt-32/);
    assert.doesNotMatch(html, /<textarea[^>]*\sdisabled(?:=""|(?=\s|>))/);
    assert.doesNotMatch(html, /<button[^>]*\sdisabled(?:=""|(?=\s|>))[^>]*>Ask AI</);
    assert.match(html, /Summary unavailable/);
    assert.match(html, /Retry/);

    // All three quick-prompt buttons meet >=40px touch target class.
    const quickPromptMatches = html.match(/min-h-\[40px\][^>]*>[^<]*(?:progressing|fours and sixes|highest-scoring)/g) ?? [];
    assert.equal(quickPromptMatches.length, 3);
  });

  it('fixes MobileTabs focus-ring clipping and AuthModal toggle wrapping at 320px', async () => {
    const MobileTabs = await loadComponent('components/layout/MobileTabs.jsx');
    const tabsHtml = renderToStaticMarkup(
      React.createElement(MobileTabs, { activeTab: 'live', onChange: () => {} })
    );
    assert.match(tabsHtml, /overflow-x-auto px-2 py-1/);
    assert.match(tabsHtml, /focus-visible:outline-offset-\[-2px\]/);

    const authSource = await readFile(path.join(CLIENT_SRC, 'components/auth/AuthModal.jsx'), 'utf8');
    const toggleMatches = authSource.match(/whitespace-nowrap rounded-lg px-2 py-2 text-xs font-semibold/g) ?? [];
    assert.equal(toggleMatches.length, 2);
  });
});

import { useState } from 'react';
import { DEFAULT_MATCH_ID } from './config/env.js';
import AppHeader from './components/layout/AppHeader.jsx';
import MobileTabs, { DEFAULT_TABS } from './components/layout/MobileTabs.jsx';
import StatusBanner from './components/ui/StatusBanner.jsx';

function PlaceholderCard({
  id,
  headingId,
  eyebrow,
  title,
  description,
  phaseLabel,
  className = '',
  children = null,
}) {
  return (
    <section
      id={id}
      aria-labelledby={headingId}
      className={`rounded-2xl border border-slate-800 bg-slate-900/70 p-5 shadow-lg shadow-black/20 ${className}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            {eyebrow}
          </p>
          <h2 id={headingId} className="mt-1 text-lg font-semibold text-white">
            {title}
          </h2>
        </div>
        <span className="shrink-0 rounded-full border border-slate-700 bg-slate-950/70 px-2.5 py-1 text-[11px] font-medium text-slate-300">
          {phaseLabel}
        </span>
      </div>
      <p className="mt-2.5 text-sm leading-6 text-slate-400">{description}</p>
      {children}
    </section>
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState('live');
  const matchId = DEFAULT_MATCH_ID;

  const isVisibleOnMobile = (tabId) => (activeTab === tabId ? 'block' : 'hidden');

  return (
    <div className="flex min-h-dvh flex-col bg-slate-950 text-slate-100">
      <a
        href="#main-content"
        className="visually-hidden fixed left-3 top-3 z-50 rounded-lg border border-emerald-400 bg-slate-950 px-4 py-2 text-sm font-semibold text-emerald-300 shadow-lg"
      >
        Skip to main content
      </a>

      <AppHeader matchId={matchId} />

      <MobileTabs
        tabs={DEFAULT_TABS}
        activeTab={activeTab}
        onChange={setActiveTab}
      />

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:py-8"
      >
        {/* Central live match header area (no fake score or fake live status) */}
        <section
          aria-labelledby="match-overview-heading"
          className="rounded-2xl border border-slate-800 bg-slate-900/80 p-5 shadow-xl shadow-black/25 sm:p-6"
        >
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                Match Center
              </p>
              <h1
                id="match-overview-heading"
                className="mt-1 text-2xl font-bold tracking-tight text-white sm:text-3xl"
              >
                Krikbuzz Match:{' '}
                <span className="font-mono text-emerald-300">{matchId}</span>
              </h1>
              <p className="mt-1.5 text-sm text-slate-400">
                Responsive broadcast shell ready for real-time backend integration.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-950/80 px-3 py-1.5 text-xs font-medium text-slate-300">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full bg-slate-500"
                />
                Stream not connected yet
              </span>
            </div>
          </div>

          <StatusBanner
            variant="empty"
            title="Placeholder workspace"
            message="No live scores, players, predictions, or chat messages are shown yet. Live WebSocket streaming will be connected in Phase 7.3."
            className="mt-5"
          />
        </section>

        {/* Responsive workspace: single active tab on mobile, 2-column broadcast grid on desktop */}
        <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
          {/* Primary column: Live scorecard, ball feed, and over summary */}
          <div
            className={`${isVisibleOnMobile('live')} space-y-5 lg:col-span-7 lg:block`}
          >
            <PlaceholderCard
              id="section-live"
              headingId="heading-live"
              eyebrow="Live Match"
              title="Scorecard &amp; Ball-by-Ball Feed"
              description="Cumulative score snapshots, over breakdowns, and live delivery commentary streamed over WebSocket will appear here."
              phaseLabel="Phase 7.3"
            >
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {['Score', 'Overs', 'Run Rate', 'Last Ball'].map((label) => (
                  <div
                    key={label}
                    className="rounded-xl border border-dashed border-slate-700/80 bg-slate-950/50 p-3"
                  >
                    <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      {label}
                    </p>
                    <p className="mt-1 font-mono text-base font-semibold text-slate-400">
                      —
                    </p>
                  </div>
                ))}
              </div>
              <div className="mt-4 rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 p-4 text-center text-sm text-slate-400">
                Waiting for live WebSocket ball feed integration.
              </div>
            </PlaceholderCard>
          </div>

          {/* Secondary column: Predictions, Chat, and AI features */}
          <div className="space-y-5 lg:col-span-5">
            <div className={`${isVisibleOnMobile('predict')} lg:block`}>
              <PlaceholderCard
                id="section-predict"
                headingId="heading-predict"
                eyebrow="Predictions &amp; Rankings"
                title="Over Predictions &amp; Leaderboard"
                description="Pick run buckets (0–5, 6–10, 11+) for upcoming zero-based overs and track live ranked leaderboard updates."
                phaseLabel="Phase 7.5"
              >
                <div className="mt-4 flex flex-wrap gap-2">
                  {['0-5 runs', '6-10 runs', '11+ runs'].map((bucket) => (
                    <span
                      key={bucket}
                      className="rounded-lg border border-dashed border-slate-700 bg-slate-950/50 px-3 py-1.5 text-xs font-medium text-slate-400"
                    >
                      {bucket}
                    </span>
                  ))}
                </div>
              </PlaceholderCard>
            </div>

            <div className={`${isVisibleOnMobile('chat')} lg:block`}>
              <PlaceholderCard
                id="section-chat"
                headingId="heading-chat"
                eyebrow="Community"
                title="Moderated Match Chat"
                description="Recent chat history and AI-moderated real-time messages for this match will appear here once connected."
                phaseLabel="Phase 7.6"
              >
                <div className="mt-4 rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 p-4 text-center text-sm text-slate-400">
                  Chat history and message composer placeholder.
                </div>
              </PlaceholderCard>
            </div>

            <div className={`${isVisibleOnMobile('ai')} lg:block`}>
              <PlaceholderCard
                id="section-ai"
                headingId="heading-ai"
                eyebrow="AI Insights"
                title="Cricket Assistant &amp; Innings Summary"
                description="Ask grounded questions about the current match and read AI-generated innings 1 and innings 2 summaries."
                phaseLabel="Phase 7.7"
              >
                <div className="mt-4 rounded-xl border border-dashed border-slate-700/80 bg-slate-950/40 p-4 text-center text-sm text-slate-400">
                  AI Q&amp;A and innings summary placeholder.
                </div>
              </PlaceholderCard>
            </div>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-800/80 bg-slate-950/80">
        <div className="mx-auto flex max-w-7xl flex-col gap-1 px-4 py-4 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <span>Krikbuzz Live — Core Frontend Foundation (Phase 7.2)</span>
          <span>API &amp; WebSocket integration arrives in Phases 7.3–7.7</span>
        </div>
      </footer>
    </div>
  );
}

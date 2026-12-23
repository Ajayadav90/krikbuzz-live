import { useRef, useState } from 'react';
import { DEFAULT_MATCH_ID } from './config/env.js';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { useMatchSocket } from './hooks/useMatchSocket.js';
import { usePredictions } from './hooks/usePredictions.js';
import AppHeader from './components/layout/AppHeader.jsx';
import MobileTabs, { DEFAULT_TABS } from './components/layout/MobileTabs.jsx';
import StatusBanner from './components/ui/StatusBanner.jsx';
import ScoreHero from './components/match/ScoreHero.jsx';
import BallFeed from './components/match/BallFeed.jsx';
import OverBreakdown from './components/match/OverBreakdown.jsx';
import PredictionPanel from './components/predictions/PredictionPanel.jsx';
import LeaderboardCard from './components/predictions/LeaderboardCard.jsx';
import AuthModal from './components/auth/AuthModal.jsx';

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

function getConnectionBanner({ status, error, hasScore, reconnect }) {
  if (status === 'connecting') {
    return {
      variant: 'connecting',
      title: 'Connecting to live match stream',
      message: 'Syncing persisted deliveries and subscribing to real-time updates.',
      onRetry: null,
    };
  }
  if (status === 'reconnecting') {
    return {
      variant: 'connecting',
      title: 'Reconnecting to live stream',
      message: error || 'Replaying any missed deliveries automatically.',
      onRetry: reconnect,
    };
  }
  if (status === 'offline') {
    return {
      variant: 'offline',
      title: 'Offline',
      message: error || 'Network connection lost. Live updates will resume once you are back online.',
      onRetry: reconnect,
    };
  }
  if (status === 'error') {
    return {
      variant: 'error',
      title: 'Live stream error',
      message: error || 'Unable to maintain the WebSocket connection.',
      onRetry: reconnect,
    };
  }
  if (status === 'connected' && !hasScore) {
    return {
      variant: 'empty',
      title: 'Connected — waiting for first delivery',
      message: 'No balls have been persisted for this match yet. Live updates will appear automatically.',
      onRetry: null,
    };
  }
  return null;
}

function MatchWorkspace() {
  const [activeTab, setActiveTab] = useState('live');
  const [authModal, setAuthModal] = useState({ open: false, mode: 'login' });
  const matchId = DEFAULT_MATCH_ID;

  const { user, isAuthenticated, logout, sessionNotice, clearSessionNotice } = useAuth();
  const predictions = usePredictions({ matchId, isAuthenticated });
  const leaderboardEventRef = useRef(predictions.applyLeaderboardEvent);
  leaderboardEventRef.current = predictions.applyLeaderboardEvent;

  const { status, score, balls, lastSeq, error, reconnect } = useMatchSocket(
    matchId,
    {
      onLeaderboardEvent: (event) => leaderboardEventRef.current?.(event),
    }
  );
  const banner = getConnectionBanner({
    status,
    error,
    hasScore: score !== null,
    reconnect,
  });

  const openAuthModal = (mode = 'login') => {
    setAuthModal({ open: true, mode });
  };

  const closeAuthModal = () => {
    setAuthModal((prev) => ({ ...prev, open: false }));
  };

  const isVisibleOnMobile = (tabId) => (activeTab === tabId ? 'block' : 'hidden');

  return (
    <div className="flex min-h-dvh flex-col bg-slate-950 text-slate-100">
      <a
        href="#main-content"
        className="visually-hidden fixed left-3 top-3 z-50 rounded-lg border border-emerald-400 bg-slate-950 px-4 py-2 text-sm font-semibold text-emerald-300 shadow-lg"
      >
        Skip to main content
      </a>

      <AppHeader
        matchId={matchId}
        user={user}
        isAuthenticated={isAuthenticated}
        onOpenAuth={() => openAuthModal('login')}
        onLogout={logout}
      />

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
        <div className="space-y-4">
          {sessionNotice && (
            <StatusBanner
              variant="offline"
              title="Session expired"
              message={sessionNotice}
              retryLabel="Sign in"
              onRetry={() => {
                clearSessionNotice();
                openAuthModal('login');
              }}
            />
          )}
          <ScoreHero
            matchId={matchId}
            score={score}
            balls={balls}
            status={status}
            lastSeq={lastSeq}
          />
          {banner && (
            <StatusBanner
              variant={banner.variant}
              title={banner.title}
              message={banner.message}
              onRetry={banner.onRetry}
            />
          )}
        </div>

        {/* Responsive workspace: single active tab on mobile, 2-column broadcast grid on desktop */}
        <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
          {/* Primary column: Live ball feed & over breakdown */}
          <div
            className={`${isVisibleOnMobile('live')} space-y-5 lg:col-span-7 lg:block`}
          >
            <BallFeed balls={balls} />
            <OverBreakdown score={score} />
          </div>

          {/* Secondary column: Predictions, Chat, and AI placeholders */}
          <div className="space-y-5 lg:col-span-5">
            <div className={`${isVisibleOnMobile('predict')} space-y-5 lg:block`}>
              <PredictionPanel
                status={status}
                score={score}
                balls={balls}
                isAuthenticated={isAuthenticated}
                onOpenAuth={() => openAuthModal('login')}
                myPredictions={predictions.myPredictions}
                predictionsLoading={predictions.predictionsLoading}
                predictionsError={predictions.predictionsError}
                isSubmitting={predictions.isSubmitting}
                submitError={predictions.submitError}
                submitSuccess={predictions.submitSuccess}
                onSubmitPrediction={predictions.submitPrediction}
                onRefreshPredictions={predictions.refreshMyPredictions}
                onClearFeedback={predictions.clearFeedback}
              />
              <LeaderboardCard
                leaderboard={predictions.leaderboard}
                loading={predictions.leaderboardLoading}
                error={predictions.leaderboardError}
                lastSettlement={predictions.lastSettlement}
                currentUserId={user?.id ?? null}
                onRefresh={predictions.refreshLeaderboard}
              />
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
                {!isAuthenticated && (
                  <button
                    type="button"
                    onClick={() => openAuthModal('login')}
                    className="mt-3 inline-flex min-h-[38px] items-center rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/20"
                  >
                    Sign in to send messages
                  </button>
                )}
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
          <span>Krikbuzz Live — Predictions &amp; Leaderboard (Phase 7.5)</span>
          <span>Chat &amp; AI arrive in Phases 7.6–7.7</span>
        </div>
      </footer>

      <AuthModal
        isOpen={authModal.open}
        initialMode={authModal.mode}
        onClose={closeAuthModal}
      />
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <MatchWorkspace />
    </AuthProvider>
  );
}

import { useEffect, useRef, useState } from 'react';
import { DEFAULT_MATCH_ID } from './config/env.js';
import { AuthProvider, useAuth } from './context/AuthContext.jsx';
import { useMatchSocket } from './hooks/useMatchSocket.js';
import { usePredictions } from './hooks/usePredictions.js';
import { useChat } from './hooks/useChat.js';
import { useAiAssistant } from './hooks/useAiAssistant.js';
import AppHeader from './components/layout/AppHeader.jsx';
import MobileTabs, { DEFAULT_TABS } from './components/layout/MobileTabs.jsx';
import StatusBanner from './components/ui/StatusBanner.jsx';
import ScoreHero from './components/match/ScoreHero.jsx';
import BallFeed from './components/match/BallFeed.jsx';
import OverBreakdown from './components/match/OverBreakdown.jsx';
import PredictionPanel from './components/predictions/PredictionPanel.jsx';
import LeaderboardCard from './components/predictions/LeaderboardCard.jsx';
import ChatPanel from './components/chat/ChatPanel.jsx';
import AiAssistantPanel from './components/ai/AiAssistantPanel.jsx';
import AuthModal from './components/auth/AuthModal.jsx';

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

function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mediaQuery = window.matchMedia('(min-width: 1024px)');
    setIsDesktop(mediaQuery.matches);
    const handleChange = (event) => setIsDesktop(event.matches);
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleChange);
      return () => mediaQuery.removeEventListener('change', handleChange);
    }
    mediaQuery.addListener?.(handleChange);
    return () => mediaQuery.removeListener?.(handleChange);
  }, []);

  return isDesktop;
}

const QUICK_SECTION_IDS = Object.freeze({
  predict: 'section-predict',
  ai: 'section-ai',
});

function MatchWorkspace() {
  const [activeTab, setActiveTab] = useState('live');
  const [authModal, setAuthModal] = useState({ open: false, mode: 'login' });
  const isDesktop = useIsDesktop();
  const matchId = DEFAULT_MATCH_ID;

  const { user, isAuthenticated, logout, sessionNotice, clearSessionNotice } = useAuth();
  const predictions = usePredictions({ matchId, isAuthenticated });
  const chat = useChat({ matchId, isAuthenticated });
  const ai = useAiAssistant({ matchId });

  const leaderboardEventRef = useRef(predictions.applyLeaderboardEvent);
  leaderboardEventRef.current = predictions.applyLeaderboardEvent;
  const chatEventRef = useRef(chat.appendLiveMessage);
  chatEventRef.current = chat.appendLiveMessage;

  const { status, score, balls, lastSeq, roundNumber, error, reconnect } = useMatchSocket(
    matchId,
    {
      onLeaderboardEvent: (event) => leaderboardEventRef.current?.(event),
      onChatEvent: (event) => chatEventRef.current?.(event),
    }
  );
  const previousRound = useRef(roundNumber);
  useEffect(() => {
    if (previousRound.current === roundNumber) return;
    previousRound.current = roundNumber;
    predictions.refreshMyPredictions();
    predictions.refreshLeaderboard();
    ai.refreshSummary();
  }, [roundNumber, predictions.refreshMyPredictions, predictions.refreshLeaderboard, ai.refreshSummary]);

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

  const handleNavigateSection = (tabId) => {
    const targetId = QUICK_SECTION_IDS[tabId];
    if (!targetId) {
      return;
    }
    if (!isDesktop) {
      setActiveTab(tabId);
    }
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior = prefersReducedMotion ? 'auto' : 'smooth';

    const scrollToTarget = () => {
      const targetEl = document.getElementById(targetId);
      if (targetEl && typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ behavior, block: 'start' });
      }
    };

    if (
      !isDesktop &&
      typeof window !== 'undefined' &&
      typeof window.requestAnimationFrame === 'function'
    ) {
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(scrollToTarget);
      });
    } else {
      scrollToTarget();
    }
  };

  const isVisibleOnMobile = (tabId) => (activeTab === tabId ? 'block' : 'hidden');
  const getPanelAriaProps = (tabId) =>
    isDesktop
      ? { id: `panel-${tabId}` }
      : {
          id: `panel-${tabId}`,
          role: 'tabpanel',
          'aria-labelledby': `tab-${tabId}`,
        };

  return (
    <div className="flex min-h-dvh flex-col bg-slate-950 text-slate-100">
      <a
        href="#main-content"
        className="visually-hidden fixed left-3 top-3 z-50 rounded-lg border border-emerald-400 bg-slate-950 px-4 py-2 text-sm font-semibold text-emerald-300 shadow-lg"
      >
        Skip to main content
      </a>

      <div className="sticky top-0 z-30">
        <AppHeader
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
      </div>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-7xl flex-1 scroll-mt-32 px-4 py-6 sm:px-6 lg:scroll-mt-20 lg:py-8"
      >
        <div className="space-y-4">
          {sessionNotice && (
            <StatusBanner
              variant="warning"
              title="Session expired"
              message={sessionNotice}
              retryLabel="Sign in"
              onRetry={() => {
                clearSessionNotice();
                openAuthModal('login');
              }}
            />
          )}
          <div className={activeTab === 'live' ? 'block' : 'hidden lg:block'}>
            <ScoreHero
              matchId={matchId}
              score={score}
              balls={balls}
              status={status}
              lastSeq={lastSeq}
              roundNumber={roundNumber}
              onNavigateSection={handleNavigateSection}
            />
          </div>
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
            {...getPanelAriaProps('live')}
            className={`${isVisibleOnMobile('live')} space-y-5 lg:col-span-7 lg:block`}
          >
            <BallFeed balls={balls} />
            <OverBreakdown score={score} />
          </div>

          {/* Secondary column: Predictions, Leaderboard, Chat, and AI Assistant */}
          <div className="space-y-5 lg:col-span-5">
            <div
              {...getPanelAriaProps('predict')}
              className={`${isVisibleOnMobile('predict')} space-y-5 lg:block`}
            >
              <PredictionPanel
                status={status}
                score={score}
                balls={balls}
                roundNumber={roundNumber}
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
                onClearSuccess={predictions.clearSubmitSuccess}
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

            <div
              {...getPanelAriaProps('chat')}
              className={`${isVisibleOnMobile('chat')} lg:block`}
            >
              <ChatPanel
                messages={chat.messages}
                historyLoading={chat.historyLoading}
                historyError={chat.historyError}
                isSending={chat.isSending}
                sendError={chat.sendError}
                sendErrorKind={chat.sendErrorKind}
                cooldownSeconds={chat.cooldownSeconds}
                isAuthenticated={isAuthenticated}
                currentUserId={user?.id ?? null}
                wsStatus={status}
                onOpenAuth={() => openAuthModal('login')}
                onSendMessage={chat.sendMessage}
                onRefreshHistory={chat.refreshHistory}
                onClearSendError={chat.clearSendError}
              />
            </div>

            <div
              {...getPanelAriaProps('ai')}
              className={`${isVisibleOnMobile('ai')} lg:block`}
            >
              <AiAssistantPanel
                question={ai.question}
                onQuestionChange={ai.setQuestion}
                qaHistory={ai.qaHistory}
                isAsking={ai.isAsking}
                askError={ai.askError}
                askErrorKind={ai.askErrorKind}
                cooldownSeconds={ai.cooldownSeconds}
                onAsk={ai.askQuestion}
                onClearAskError={ai.clearAskError}
                selectedInnings={ai.selectedInnings}
                onSelectInnings={ai.setSelectedInnings}
                summary={ai.summary}
                summaryLoading={ai.summaryLoading}
                summaryError={ai.summaryError}
                onRefreshSummary={ai.refreshSummary}
              />
            </div>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-800/80 bg-slate-950/80">
        <div className="mx-auto flex max-w-7xl flex-col gap-1 px-4 py-4 text-xs text-slate-400 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <span>Krikbuzz Live — Live Cricket, Predictions, Chat &amp; AI</span>
          <span>Powered by real-time PostgreSQL &amp; WebSockets</span>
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

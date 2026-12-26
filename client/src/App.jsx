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
import PreviousResultCard from './components/match/PreviousResultCard.jsx';
import ScoreHero from './components/match/ScoreHero.jsx';
import BallFeed from './components/match/BallFeed.jsx';
import OverBreakdown from './components/match/OverBreakdown.jsx';
import PlayerScorecard from './components/match/PlayerScorecard.jsx';
import { readPublicScore, savePublicScore } from './lib/offlineScorecard.js';
import { getMatchPresentation } from './lib/matchPresentation.js';
import PredictionPanel from './components/predictions/PredictionPanel.jsx';
import LeaderboardCard from './components/predictions/LeaderboardCard.jsx';
import ChatPanel from './components/chat/ChatPanel.jsx';
import AiAssistantPanel from './components/ai/AiAssistantPanel.jsx';
import AuthModal from './components/auth/AuthModal.jsx';
import AccountModal from './components/auth/AccountModal.jsx';
import { applyTheme, loadTheme, saveTheme } from './lib/themePreference.js';

function getConnectionBanner({ status, error, hasScore, reconnect }) {
  if (status === 'connecting') {
    return {
      variant: 'connecting',
      title: 'Connecting to live match stream',
      message: 'Fetching the latest score.',
      onRetry: null,
    };
  }
  if (status === 'reconnecting') {
    return {
      variant: 'connecting',
      title: 'Reconnecting to live stream',
      message: error || 'Catching up on missed balls.',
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
      message: 'Live updates will begin with the first ball.',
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
  const [theme, setTheme] = useState(() => loadTheme());
  const [accountOpen, setAccountOpen] = useState(false);
  const [authModal, setAuthModal] = useState({ open: false, mode: 'login' });
  const isDesktop = useIsDesktop();
  const matchId = DEFAULT_MATCH_ID;

  const { user, isAuthenticated, logout, sessionNotice, clearSessionNotice } = useAuth();
  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!isAuthenticated) setAccountOpen(false);
  }, [isAuthenticated]);

  const predictions = usePredictions({ matchId, isAuthenticated, userId: user?.id, combined: true });
  const chat = useChat({ matchId, isAuthenticated });
  const ai = useAiAssistant({ matchId });

  const leaderboardEventRef = useRef(predictions.applyLeaderboardEvent);
  leaderboardEventRef.current = predictions.applyLeaderboardEvent;
  const eventSettlementRef = useRef(null);
  eventSettlementRef.current = () => {
    predictions.refreshLeaderboard();
    predictions.refreshMyPredictions({ silent: true });
  };
  const chatEventRef = useRef(chat.appendLiveMessage);
  chatEventRef.current = chat.appendLiveMessage;

  const { status, score, balls, lastSeq, roundNumber, fixture, latestResult, error, reconnect } = useMatchSocket(
    matchId,
    {
      onEventPredictionSettled: () => eventSettlementRef.current?.(),
      onLeaderboardEvent: (event) => leaderboardEventRef.current?.(event),
      onChatEvent: (event) => chatEventRef.current?.(event),
    }
  );
  // Display-only public cache. Never hydrate the WS cursor or prediction eligibility
  // from storage; the server bootstrap/replay remains authoritative.
  const [cachedScore,setCachedScore] = useState(()=>readPublicScore(matchId));
  useEffect(()=>{
    if(!score || !lastSeq) return;
    const item=savePublicScore(matchId,{score,balls,lastSeq,roundNumber,fixture,latestResult});
    if(item) setCachedScore(item);
  },[matchId,score,balls,lastSeq,roundNumber,fixture,latestResult]);
  const showingSaved=!score&&status!=='connected'&&cachedScore?.matchId===matchId;
  const displayScore=score??(showingSaved?cachedScore.score:null);
  const displayBalls=showingSaved?cachedScore.balls:balls;
  const displayFixture=showingSaved?cachedScore.fixture:fixture;
  const displayRound=showingSaved?cachedScore.roundNumber:roundNumber;
  const displaySeq=showingSaved?cachedScore.lastSeq:lastSeq;
  // Non-ball settlement events are not replayed. Refresh standings/history on reconnect.
  useEffect(() => {
    if (status === 'connected') {
      predictions.refreshLeaderboard();
      predictions.refreshMyPredictions({ silent: true });
    }
  }, [status, predictions.refreshLeaderboard, predictions.refreshMyPredictions]);

  const previousRound = useRef(roundNumber);
  useEffect(() => {
    if (previousRound.current === roundNumber) return;
    previousRound.current = roundNumber;
    predictions.refreshMyPredictions();
    predictions.refreshLeaderboard();
    ai.refreshSummary();
  }, [roundNumber, predictions.refreshMyPredictions, predictions.refreshLeaderboard, ai.refreshSummary]);

  // Refresh completed innings summaries once, without polling or blocking play.
  const summaryCompletionRef=useRef(new Set());
  const presentation=getMatchPresentation(matchId,score,fixture);
  const summaryInnings=ai.selectedInnings;
  const completedSummary=Boolean(score?.innings?.[summaryInnings]?.total_deliveries&&(
    presentation.complete || (summaryInnings===1&&(presentation.inningsBreak||score.innings?.[2]?.total_deliveries>0))
  ));
  useEffect(()=>{
    if(status!=='connected'||!completedSummary||(!isDesktop&&activeTab!=='ai')) return;
    const key=roundNumber+':'+summaryInnings;
    if(summaryCompletionRef.current.has(key)) return;
    summaryCompletionRef.current.add(key);
    // Bound memory across the endlessly looping demo.
    if(summaryCompletionRef.current.size>16) summaryCompletionRef.current.delete(summaryCompletionRef.current.values().next().value);
    ai.refreshSummary();
  },[status,completedSummary,isDesktop,activeTab,roundNumber,summaryInnings,ai.refreshSummary]);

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
    <div className="flex min-h-dvh flex-col bg-kb-page text-kb-ink">
      <a
        href="#main-content"
        className="visually-hidden fixed left-3 top-3 z-50 rounded-lg border border-emerald-400 bg-kb-soft px-4 py-2 text-sm font-semibold text-emerald-700 shadow-lg"
      >
        Skip to main content
      </a>

      <div className="sticky top-0 z-30">
        <AppHeader
          user={user}
          isAuthenticated={isAuthenticated}
          onOpenAuth={() => openAuthModal('login')}
          onLogout={logout}
          onOpenAccount={() => setAccountOpen(true)}
          theme={theme}
          onToggleTheme={() => setTheme(value => value === 'dark' ? 'light' : 'dark')}
        />

        <MobileTabs
          tabs={DEFAULT_TABS}
          activeTab={activeTab}
          onChange={(tabId) => {
            setActiveTab(tabId);
            window.scrollTo({ top: 0, behavior: 'auto' });
          }}
        />
      </div>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto w-full max-w-6xl flex-1 scroll-mt-32 px-3 pt-3 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:px-5 lg:scroll-mt-20 lg:py-6"
      >
        <div className="space-y-3">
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
          <div>
            <ScoreHero
              matchId={matchId}
              score={displayScore}
              fixture={displayFixture}
              balls={displayBalls}
              status={status}
              lastSeq={displaySeq}
              roundNumber={displayRound}
              onNavigateSection={handleNavigateSection}
              compact={!isDesktop && activeTab !== 'live'}
            />
            {status!=='connected'&&displayScore&&cachedScore&&<p role="status" className="mt-2 rounded-md border border-kb-line bg-kb-soft px-3 py-2 text-sm text-slate-600">Last saved score · {new Date(cachedScore.savedAt).toLocaleString()} · not live</p>}
            <PreviousResultCard result={showingSaved?cachedScore.latestResult:latestResult} roundNumber={displayRound} />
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
        <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-start">
          {/* Primary column: Live ball feed & over breakdown */}
          <div className={`${activeTab === 'live' || activeTab === 'overs' ? 'block' : 'hidden'} min-w-0 space-y-3 lg:col-span-7 lg:block`}>
            <div
              {...getPanelAriaProps('live')}
              className={`${isVisibleOnMobile('live')} lg:block`}
            >
              <PlayerScorecard matchId={matchId} roundNumber={displayRound} status={status} enabled={isDesktop||activeTab==='live'} />
              <div className="mt-3"><BallFeed matchId={matchId} fixture={displayFixture} key={displayRound} balls={displayBalls} /></div>
            </div>
            <div
              {...getPanelAriaProps('overs')}
              className={`${isVisibleOnMobile('overs')} lg:block`}
            >
              <OverBreakdown matchId={matchId} fixture={displayFixture} key={displayRound} score={displayScore} />
            </div>
          </div>

          {/* Secondary column: Predictions, Leaderboard, Chat, and AI Assistant */}
          <div className={`${activeTab === 'live' || activeTab === 'overs' ? 'hidden' : 'block'} min-w-0 space-y-3 lg:col-span-5 lg:block`}>
            <div
              {...getPanelAriaProps('predict')}
              className={`${isVisibleOnMobile('predict')} space-y-3 lg:block`}
            >
              <PredictionPanel
                key={`${matchId}:${user?.id ?? "guest"}`}
                matchId={matchId}
                fixture={fixture}
                status={status}
                score={score}
                balls={balls}
                roundNumber={roundNumber}
                isAuthenticated={isAuthenticated}
                onOpenAuth={() => openAuthModal('login')}
                myPredictions={predictions.myPredictions}
                myEventPredictions={predictions.myEventPredictions}
                historyReady={predictions.historyReady && predictions.historyRound === roundNumber}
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
                combined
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
                matchId={matchId}
                fixture={fixture}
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

      <footer className="hidden border-t border-kb-line bg-white lg:block">
        <div className="mx-auto max-w-6xl px-5 py-4 text-xs text-slate-600">
          Krikbuzz Live · Simulated cricket match
        </div>
      </footer>

      <AuthModal
        isOpen={authModal.open}
        initialMode={authModal.mode}
        onClose={closeAuthModal}
      />
      {isAuthenticated && <AccountModal key={user.id} isOpen={accountOpen} user={user} onClose={() => setAccountOpen(false)} />}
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

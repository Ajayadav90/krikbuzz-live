/**
 * Responsive top header for Krikbuzz Live.
 * Displays brand identity, active match identifier, and real sign-in/account controls.
 */
export default function AppHeader({
  matchId = 'demo',
  user = null,
  isAuthenticated = false,
  onOpenAuth = null,
  onLogout = null,
}) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur-md">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
            <svg
              aria-hidden="true"
              className="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="12" cy="12" r="8.5" />
              <path d="M6.5 7.5c3.5 1.8 7.5 1.8 11 0" />
              <path d="M6.5 16.5c3.5-1.8 7.5-1.8 11 0" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-base font-bold tracking-tight text-white sm:text-lg">
                Krikbuzz Live
              </span>
              <span className="hidden rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-300 sm:inline-block">
                {matchId}
              </span>
            </div>
            <p className="truncate text-xs text-slate-400">
              Real-time cricket scores, predictions &amp; AI
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] font-medium text-slate-300 sm:hidden">
            {matchId}
          </span>

          {isAuthenticated && user ? (
            <div className="flex items-center gap-2">
              <span
                className="inline-flex max-w-[10rem] items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-950/50 px-2.5 py-1.5 text-xs font-semibold text-emerald-200 sm:max-w-[12rem] sm:text-sm"
                title={user.name}
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full bg-emerald-400"
                />
                <span className="truncate">{user.name}</span>
              </span>
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex min-h-[40px] items-center rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:border-slate-500 hover:bg-slate-800 sm:text-sm"
              >
                Sign out
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-sm font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/25 sm:px-3.5"
            >
              <svg
                aria-hidden="true"
                className="h-4 w-4 text-emerald-300"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="8" r="4" />
                <path d="M5 20a7 7 0 0 1 14 0" />
              </svg>
              <span>Sign in</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

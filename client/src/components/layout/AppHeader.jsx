/**
 * Responsive top header for Krikbuzz Live.
 * Displays brand identity, active match identifier, and real sign-in/account controls.
 */
export default function AppHeader({
  user = null,
  isAuthenticated = false,
  onOpenAuth = null,
  onLogout = null,
  onOpenAccount = null,
  theme = 'light',
  onToggleTheme = null,
}) {
  return (
    <header className="border-b border-emerald-900 bg-[#16372b] text-white">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2.5 sm:gap-3 sm:px-6 sm:py-3">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <div aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#d9efb4] text-lg font-extrabold text-[#16372b] sm:h-9 sm:w-9">
            K
          </div>
          <div className="min-w-0">
            <span className="block truncate text-base font-extrabold tracking-tight text-white sm:text-lg">
              Krikbuzz Live
            </span>
            <p className="hidden truncate text-xs text-[#d4e5d7] sm:block">
              Match centre
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          {onToggleTheme && (
            <button type="button" aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-pressed={theme === 'dark'} onClick={onToggleTheme}
              className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-[#668575] bg-[#244a3b] text-[#d9efb4] hover:bg-[#315e4b]">
              <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                {theme === 'dark' ? <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></> : <path d="M20.9 13.35A9 9 0 0 1 10.65 3.1 9 9 0 1 0 20.9 13.35Z"/>}
              </svg>
            </button>
          )}
          {isAuthenticated && user ? (
            <div className="flex items-center gap-1.5 sm:gap-2">
              <button type="button" onClick={onOpenAccount} aria-label="Open my account"
                className="inline-flex min-h-[40px] max-w-[4.5rem] items-center gap-1.5 rounded-lg border border-[#668575] bg-[#244a3b] px-2 py-1.5 text-xs font-semibold text-white sm:max-w-[12rem] sm:px-2.5 sm:text-sm"
                title={user.name}
              >
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 rounded-full bg-[#d9efb4]"
                />
                <span className="truncate">{user.name}</span>
              </button>
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex min-h-[40px] shrink-0 items-center whitespace-nowrap rounded-lg border border-[#668575] bg-[#244a3b] px-2.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#315e4b] sm:px-3 sm:text-sm"
              >
                Sign out
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#668575] bg-[#244a3b] px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-[#315e4b] sm:px-3.5"
            >
              <svg
                aria-hidden="true"
                className="h-4 w-4 text-[#d9efb4]"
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

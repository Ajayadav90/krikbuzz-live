const VARIANT_CONFIG = Object.freeze({
  loading: Object.freeze({
    role: 'status',
    ariaLive: 'polite',
    containerClass: 'border-slate-700/80 bg-slate-900/90 text-slate-200',
    iconClass: 'text-slate-300',
    defaultTitle: 'Loading',
  }),
  connecting: Object.freeze({
    role: 'status',
    ariaLive: 'polite',
    containerClass: 'border-sky-500/40 bg-sky-950/40 text-sky-100',
    iconClass: 'text-sky-300',
    defaultTitle: 'Connecting',
  }),
  success: Object.freeze({
    role: 'status',
    ariaLive: 'polite',
    containerClass: 'border-emerald-500/40 bg-emerald-950/40 text-emerald-100',
    iconClass: 'text-emerald-300',
    defaultTitle: 'Ready',
  }),
  empty: Object.freeze({
    role: 'status',
    ariaLive: 'polite',
    containerClass: 'border-slate-700/80 bg-slate-900/75 text-slate-200',
    iconClass: 'text-slate-400',
    defaultTitle: 'No data yet',
  }),
  warning: Object.freeze({
    role: 'alert',
    ariaLive: 'assertive',
    containerClass: 'border-amber-500/45 bg-amber-950/40 text-amber-100',
    iconClass: 'text-amber-300',
    defaultTitle: 'Notice',
  }),
  offline: Object.freeze({
    role: 'alert',
    ariaLive: 'assertive',
    containerClass: 'border-amber-500/45 bg-amber-950/40 text-amber-100',
    iconClass: 'text-amber-300',
    defaultTitle: 'Offline',
  }),
  error: Object.freeze({
    role: 'alert',
    ariaLive: 'assertive',
    containerClass: 'border-rose-500/45 bg-rose-950/40 text-rose-100',
    iconClass: 'text-rose-300',
    defaultTitle: 'Something went wrong',
  }),
});

function BannerIcon({ variant, className }) {
  if (variant === 'loading' || variant === 'connecting') {
    return (
      <svg
        aria-hidden="true"
        className={`h-5 w-5 shrink-0 animate-spin ${className}`}
        viewBox="0 0 24 24"
        fill="none"
      >
        <circle
          cx="12"
          cy="12"
          r="9"
          stroke="currentColor"
          strokeWidth="2.2"
          opacity="0.25"
        />
        <path
          d="M21 12a9 9 0 0 0-9-9"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  if (variant === 'success') {
    return (
      <svg
        aria-hidden="true"
        className={`h-5 w-5 shrink-0 ${className}`}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m8.5 12.5 2.2 2.2 4.8-5.2" />
      </svg>
    );
  }

  if (variant === 'error') {
    return (
      <svg
        aria-hidden="true"
        className={`h-5 w-5 shrink-0 ${className}`}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="m9 9 6 6M15 9l-6 6" />
      </svg>
    );
  }

  if (variant === 'warning') {
    return (
      <svg
        aria-hidden="true"
        className={`h-5 w-5 shrink-0 ${className}`}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M12 9v4" />
        <path d="M12 17h.01" />
        <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z" />
      </svg>
    );
  }

  if (variant === 'offline') {
    return (
      <svg
        aria-hidden="true"
        className={`h-5 w-5 shrink-0 ${className}`}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M2 8.8a15 15 0 0 1 20 0" />
        <path d="M5.5 12.5a10 10 0 0 1 13 0" />
        <path d="M9 16.2a5 5 0 0 1 6 0" />
        <path d="m3 3 18 18" />
      </svg>
    );
  }

  return (
    <svg
      aria-hidden="true"
      className={`h-5 w-5 shrink-0 ${className}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v4" />
      <path d="M12 16h.01" />
    </svg>
  );
}

/**
 * Accessible status feedback banner supporting loading, connecting, success,
 * empty, warning, offline, and error states without relying on color alone.
 */
export default function StatusBanner({
  variant = 'empty',
  title,
  message,
  onRetry = null,
  retryLabel = 'Retry',
  className = '',
}) {
  const config = VARIANT_CONFIG[variant] ?? VARIANT_CONFIG.empty;
  const resolvedTitle = title || config.defaultTitle;

  return (
    <div
      role={config.role}
      aria-live={config.ariaLive}
      className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between ${config.containerClass} ${className}`}
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5">
          <BannerIcon variant={variant} className={config.iconClass} />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold leading-5">{resolvedTitle}</p>
          {message && (
            <p className="mt-1 text-sm leading-5 opacity-90">{message}</p>
          )}
        </div>
      </div>

      {typeof onRetry === 'function' && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-[40px] shrink-0 items-center justify-center rounded-lg border border-current/30 bg-slate-950/40 px-3.5 py-2 text-sm font-medium hover:bg-slate-950/65"
        >
          {retryLabel}
        </button>
      )}
    </div>
  );
}

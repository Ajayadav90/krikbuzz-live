import { useEffect, useId, useRef, useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME_LENGTH = 100;
const MAX_PASSWORD_BYTES = 72;

function getUtf8ByteLength(value) {
  return new TextEncoder().encode(value).length;
}

function validateFields({ mode, name, email, password }) {
  const errors = {};

  if (mode === 'signup') {
    const trimmedName = name.trim();
    if (!trimmedName) {
      errors.name = 'Name is required.';
    } else if (trimmedName.length > MAX_NAME_LENGTH) {
      errors.name = `Name must be at most ${MAX_NAME_LENGTH} characters.`;
    }
  }

  const trimmedEmail = email.trim();
  if (!trimmedEmail) {
    errors.email = 'Email is required.';
  } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
    errors.email = 'Enter a valid email address.';
  }

  if (!password) {
    errors.password = 'Password is required.';
  } else if (getUtf8ByteLength(password) > MAX_PASSWORD_BYTES) {
    errors.password = `Password must not exceed ${MAX_PASSWORD_BYTES} bytes.`;
  }

  return errors;
}

/**
 * Accessible native <dialog> supporting Sign In and Create Account modes.
 * Provides client-side validation, loading protection against duplicate submits,
 * clear backend error feedback, Escape/backdrop dismissal, and never logs credentials.
 */
export default function AuthModal({
  isOpen,
  initialMode = 'login',
  onClose,
}) {
  const { login, signup, sessionNotice } = useAuth();
  const dialogRef = useRef(null);
  const nameInputRef = useRef(null);
  const emailInputRef = useRef(null);
  const wasOpenRef = useRef(false);
  const pendingFocusModeRef = useRef(null);
  const submittingRef = useRef(false);
  const titleId = useId();
  const nameId = useId();
  const emailId = useId();
  const passwordId = useId();
  const nameErrorId = useId();
  const emailErrorId = useId();
  const passwordErrorId = useId();

  const [mode, setMode] = useState(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    if (isOpen) {
      if (!wasOpenRef.current) {
        wasOpenRef.current = true;
        pendingFocusModeRef.current = initialMode;
        setMode(initialMode);
        setFieldErrors({});
        setServerError('');
        setPassword('');
      }
      if (!dialog.open) {
        dialog.showModal();
      }
    } else {
      wasOpenRef.current = false;
      pendingFocusModeRef.current = null;
      if (dialog.open) {
        dialog.close();
      }
    }
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (!isOpen || !pendingFocusModeRef.current || mode !== pendingFocusModeRef.current) {
      return;
    }
    const target = mode === 'signup' ? nameInputRef.current : emailInputRef.current;
    if (target && !target.disabled && typeof target.focus === 'function') {
      pendingFocusModeRef.current = null;
      target.focus();
    }
  }, [isOpen, mode]);

  function handleModeSwitch(nextMode) {
    if (isSubmitting || nextMode === mode) {
      return;
    }
    setMode(nextMode);
    setFieldErrors({});
    setServerError('');
  }

  function handleClose() {
    if (isSubmitting) {
      return;
    }
    setPassword('');
    setFieldErrors({});
    setServerError('');
    if (typeof onClose === 'function') {
      onClose();
    }
  }

  function handleDialogCancel(event) {
    event.preventDefault();
    handleClose();
  }

  function handleBackdropClick(event) {
    if (event.target === dialogRef.current) {
      handleClose();
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (submittingRef.current) {
      return;
    }

    const errors = validateFields({ mode, name, email, password });
    setFieldErrors(errors);
    setServerError('');

    if (Object.keys(errors).length > 0) {
      return;
    }

    submittingRef.current = true;
    setIsSubmitting(true);

    try {
      if (mode === 'signup') {
        await signup({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          password,
        });
      } else {
        await login({
          email: email.trim().toLowerCase(),
          password,
        });
      }
      setName('');
      setEmail('');
      setPassword('');
      if (typeof onClose === 'function') {
        onClose();
      }
    } catch (err) {
      setServerError(
        err?.message || 'Authentication failed. Please check your details and try again.'
      );
    } finally {
      submittingRef.current = false;
      setIsSubmitting(false);
    }
  }

  const isSignup = mode === 'signup';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleDialogCancel}
      onClick={handleBackdropClick}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-slate-700/90 bg-slate-900 p-0 text-slate-100 shadow-2xl shadow-black/60 backdrop:bg-slate-950/75 backdrop:backdrop-blur-sm"
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
              Krikbuzz Live Account
            </p>
            <h2 id={titleId} className="mt-1 text-xl font-bold text-white">
              {isSignup ? 'Create Account' : 'Sign In'}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isSubmitting}
            aria-label="Close authentication dialog"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-950/60 text-slate-300 hover:bg-slate-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            <svg
              aria-hidden="true"
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        {/* Mode toggle */}
        <div
          role="group"
          aria-label="Authentication mode"
          className="mt-5 grid grid-cols-2 gap-1 rounded-xl border border-slate-800 bg-slate-950/70 p-1"
        >
          <button
            type="button"
            aria-pressed={!isSignup}
            onClick={() => handleModeSwitch('login')}
            disabled={isSubmitting}
            className={`min-h-[40px] whitespace-nowrap rounded-lg px-2 py-2 text-xs font-semibold transition-colors sm:px-3 sm:text-sm ${
              !isSignup
                ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Sign in
          </button>
          <button
            type="button"
            aria-pressed={isSignup}
            onClick={() => handleModeSwitch('signup')}
            disabled={isSubmitting}
            className={`min-h-[40px] whitespace-nowrap rounded-lg px-2 py-2 text-xs font-semibold transition-colors sm:px-3 sm:text-sm ${
              isSignup
                ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-500/40'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Create account
          </button>
        </div>

        {sessionNotice && !serverError && (
          <div
            role="status"
            className="mt-4 rounded-xl border border-amber-500/40 bg-amber-950/40 px-3.5 py-2.5 text-sm text-amber-100"
          >
            {sessionNotice}
          </div>
        )}

        {serverError && (
          <div
            role="alert"
            aria-live="assertive"
            className="mt-4 rounded-xl border border-rose-500/45 bg-rose-950/40 px-3.5 py-2.5 text-sm text-rose-100"
          >
            {serverError}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="mt-5 space-y-4">
          {isSignup && (
            <div>
              <label
                htmlFor={nameId}
                className="block text-sm font-medium text-slate-200"
              >
                Name
              </label>
              <input
                ref={nameInputRef}
                id={nameId}
                name="name"
                type="text"
                autoComplete="name"
                required
                disabled={isSubmitting}
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={fieldErrors.name ? nameErrorId : undefined}
                placeholder="Your display name"
                className="mt-1.5 block min-h-[44px] w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 disabled:opacity-60"
              />
              {fieldErrors.name && (
                <p id={nameErrorId} className="mt-1 text-xs font-medium text-rose-300">
                  {fieldErrors.name}
                </p>
              )}
            </div>
          )}

          <div>
            <label
              htmlFor={emailId}
              className="block text-sm font-medium text-slate-200"
            >
              Email
            </label>
            <input
              ref={emailInputRef}
              id={emailId}
              name="email"
              type="email"
              autoComplete="email"
              required
              disabled={isSubmitting}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={Boolean(fieldErrors.email)}
              aria-describedby={fieldErrors.email ? emailErrorId : undefined}
              placeholder="you@example.com"
              className="mt-1.5 block min-h-[44px] w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 disabled:opacity-60"
            />
            {fieldErrors.email && (
              <p id={emailErrorId} className="mt-1 text-xs font-medium text-rose-300">
                {fieldErrors.email}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor={passwordId}
              className="block text-sm font-medium text-slate-200"
            >
              Password
            </label>
            <input
              id={passwordId}
              name="password"
              type="password"
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              required
              disabled={isSubmitting}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={fieldErrors.password ? passwordErrorId : undefined}
              placeholder="Enter password"
              className="mt-1.5 block min-h-[44px] w-full rounded-xl border border-slate-700 bg-slate-950/80 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 disabled:opacity-60"
            />
            {fieldErrors.password && (
              <p id={passwordErrorId} className="mt-1 text-xs font-medium text-rose-300">
                {fieldErrors.password}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={isSubmitting}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSubmitting
              ? isSignup
                ? 'Creating account...'
                : 'Signing in...'
              : isSignup
                ? 'Create account'
                : 'Sign in'}
          </button>
        </form>

        <p className="mt-4 text-center text-xs text-slate-400">
          {isSignup ? 'Already have an account?' : 'New to Krikbuzz Live?'}{' '}
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => handleModeSwitch(isSignup ? 'login' : 'signup')}
            className="font-semibold text-emerald-300 underline underline-offset-2 hover:text-emerald-200 disabled:opacity-60"
          >
            {isSignup ? 'Sign in' : 'Create an account'}
          </button>
        </p>
      </div>
    </dialog>
  );
}

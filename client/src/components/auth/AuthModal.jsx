import { useEffect, useId, useRef, useState } from 'react';
import { passwordStrength, MAX_PASSWORD_BYTES } from '../../lib/passwordStrength.js';
import { useAuth } from '../../context/AuthContext.jsx';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_NAME_LENGTH = 100;

function getUtf8ByteLength(value) {
  return new TextEncoder().encode(value).length;
}

function validateFields({ mode, name, email, password, confirmPassword }) {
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

  if (mode === 'signup') {
    const check = passwordStrength(password, { name, email });
    if (!check.accepted && !errors.password) errors.password = check.message;
    if (!confirmPassword || password !== confirmPassword) errors.confirmPassword = 'Passwords must match.';
  }
  return errors;
}

function PasswordVisibilityButton({ visible, onToggle, disabled, inputId, confirmation = false }) {
  const label = (visible ? 'Hide ' : 'Show ') + (confirmation ? 'confirmation password' : 'password');
  return (
    <button type="button" aria-label={label} title={label} aria-controls={inputId}
      aria-pressed={visible} onClick={onToggle} disabled={disabled}
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-kb-control bg-kb-soft text-slate-700 hover:text-slate-900 disabled:opacity-60">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
        strokeLinecap="round" strokeLinejoin="round" className="size-5">
        {visible ? <>
          <path d="M3 3 21 21M10.6 10.7a2 2 0 0 0 2.7 2.7M6.3 6.5C3.6 8.3 2 12 2 12s3.6 7 10 7a10 10 0 0 0 5.5-1.6M10 5.2A11 11 0 0 1 12 5c6.4 0 10 7 10 7a14.5 14.5 0 0 1-2.2 3.2"/>
        </> : <>
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/>
          <circle cx="12" cy="12" r="3"/>
        </>}
      </svg>
    </button>
  );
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
  const confirmId = useId();
  const confirmErrorId = useId();
  const strengthId = useId();

  const [mode, setMode] = useState(initialMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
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
        setConfirmPassword('');
        setShowPassword(false);
        setShowConfirmPassword(false);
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
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
    setFieldErrors({});
    setServerError('');
  }

  function handleClose() {
    if (isSubmitting) {
      return;
    }
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setShowConfirmPassword(false);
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

    const errors = validateFields({ mode, name, email, password, confirmPassword });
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
      setConfirmPassword('');
      setShowPassword(false);
      setShowConfirmPassword(false);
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
  const strength = passwordStrength(password, { name, email });

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={handleDialogCancel}
      onClick={handleBackdropClick}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-kb-line bg-white p-0 text-slate-900 shadow-2xl shadow-black/60 backdrop:bg-black/70 backdrop:backdrop-blur-sm"
    >
      <div className="p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">
              Krikbuzz Live Account
            </p>
            <h2 id={titleId} className="mt-1 text-xl font-bold text-slate-900">
              {isSignup ? 'Create Account' : 'Sign In'}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isSubmitting}
            aria-label="Close authentication dialog"
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-kb-line bg-kb-soft text-slate-700 hover:bg-kb-soft hover:text-slate-900 disabled:cursor-not-allowed disabled:opacity-50"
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
          className="mt-5 grid grid-cols-2 gap-1 rounded-lg border border-kb-line bg-kb-soft p-1"
        >
          <button
            type="button"
            aria-pressed={!isSignup}
            onClick={() => handleModeSwitch('login')}
            disabled={isSubmitting}
            className={`min-h-[40px] whitespace-nowrap rounded-lg px-2 py-2 text-xs font-semibold transition-colors sm:px-3 sm:text-sm ${
              !isSignup
                ? 'bg-emerald-500/20 text-emerald-700 ring-1 ring-emerald-500/40'
                : 'text-slate-600 hover:text-slate-900'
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
                ? 'bg-emerald-500/20 text-emerald-700 ring-1 ring-emerald-500/40'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Create account
          </button>
        </div>

        {sessionNotice && !serverError && (
          <div
            role="status"
            className="mt-4 rounded-lg border border-amber-500/40 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800"
          >
            {sessionNotice}
          </div>
        )}

        {serverError && (
          <div
            role="alert"
            aria-live="assertive"
            className="mt-4 rounded-lg border border-rose-500/45 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700"
          >
            {serverError}
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="mt-5 space-y-4">
          {isSignup && (
            <div>
              <label
                htmlFor={nameId}
                className="block text-sm font-medium text-slate-800"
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
                className="mt-1.5 block min-h-[44px] w-full rounded-lg border border-kb-control bg-kb-soft px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-500 disabled:opacity-60"
              />
              {fieldErrors.name && (
                <p id={nameErrorId} className="mt-1 text-xs font-medium text-rose-700">
                  {fieldErrors.name}
                </p>
              )}
            </div>
          )}

          <div>
            <label
              htmlFor={emailId}
              className="block text-sm font-medium text-slate-800"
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
              className="mt-1.5 block min-h-[44px] w-full rounded-lg border border-kb-control bg-kb-soft px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-500 disabled:opacity-60"
            />
            {fieldErrors.email && (
              <p id={emailErrorId} className="mt-1 text-xs font-medium text-rose-700">
                {fieldErrors.email}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor={passwordId}
              className="block text-sm font-medium text-slate-800"
            >
              Password
            </label>
            <div className="mt-1.5 flex items-stretch gap-2">
            <input
              id={passwordId}
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              required
              disabled={isSubmitting}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={Boolean(fieldErrors.password)}
              aria-describedby={[fieldErrors.password ? passwordErrorId : '', isSignup ? strengthId : ''].filter(Boolean).join(' ') || undefined}
              placeholder="Enter password"
              className="block min-h-[44px] min-w-0 w-full rounded-lg border border-kb-control bg-kb-soft px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-500 disabled:opacity-60"
            />
            <PasswordVisibilityButton visible={showPassword} inputId={passwordId}
              onToggle={() => setShowPassword(v => !v)} disabled={isSubmitting} />
            </div>
            {fieldErrors.password && (
              <p id={passwordErrorId} className="mt-1 text-xs font-medium text-rose-700">
                {fieldErrors.password}
              </p>
            )}
          </div>

          {isSignup && (
            <>
              <div id={strengthId} className="space-y-1.5" aria-live="polite">
                <div className="grid grid-cols-3 gap-1" aria-hidden="true">
                  {[1,2,3].map(n => <span key={n} className={`h-1.5 rounded-full ${n <= strength.level ? strength.level <= 1 ? 'bg-red-600' : strength.level === 2 ? 'bg-amber-600' : 'bg-emerald-400' : 'bg-kb-line'}`} />)}
                </div>
                <p className="text-xs font-semibold text-slate-900">{strength.label}</p>
                <p className="text-xs text-slate-600">{strength.message}</p>
              </div>
              <div>
                <label htmlFor={confirmId} className="block text-sm font-medium text-slate-800">Confirm password</label>
                <div className="mt-1.5 flex items-stretch gap-2">
                <input id={confirmId} name="confirmPassword" type={showConfirmPassword ? 'text' : 'password'} autoComplete="new-password"
                  required disabled={isSubmitting} value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)}
                  aria-invalid={Boolean(fieldErrors.confirmPassword)} aria-describedby={fieldErrors.confirmPassword ? confirmErrorId : undefined}
                  placeholder="Re-enter password" className="block min-w-0 min-h-[44px] w-full rounded-lg border border-kb-control bg-kb-soft px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-500 disabled:opacity-60" />
                <PasswordVisibilityButton visible={showConfirmPassword} inputId={confirmId} confirmation
                  onToggle={() => setShowConfirmPassword(v => !v)} disabled={isSubmitting} />
                </div>
                {fieldErrors.confirmPassword && <p id={confirmErrorId} className="mt-1 text-xs font-medium text-rose-700">{fieldErrors.confirmPassword}</p>}
              </div>
            </>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="inline-flex min-h-[44px] w-full items-center justify-center rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-60"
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

        <p className="mt-4 text-center text-xs text-slate-600">
          {isSignup ? 'Already have an account?' : 'New to Krikbuzz Live?'}{' '}
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => handleModeSwitch(isSignup ? 'login' : 'signup')}
            className="font-semibold text-emerald-700 underline underline-offset-2 hover:text-emerald-700 disabled:opacity-60"
          >
            {isSignup ? 'Sign in' : 'Create an account'}
          </button>
        </p>
      </div>
    </dialog>
  );
}

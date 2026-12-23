import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ApiError, configureApiAuth } from '../lib/apiClient.js';
import {
  clearStoredSession,
  isTokenUsable,
  loadStoredSession,
  saveStoredSession,
} from '../lib/authSession.js';
import { loginRequest, signupRequest } from '../services/authApi.js';

const AuthContext = createContext(null);

/**
 * Provides client-side JWT authentication state backed by `{ token, user }` in localStorage.
 * - Restores valid sessions on refresh without calling `/api/auth/me`.
 * - Discards malformed or expired tokens immediately.
 * - Registers `apiClient` token injection and 401 session cleanup via `configureApiAuth`
 *   (avoiding circular imports and never clearing sessions on public failures).
 * - Never attaches JWTs to WebSocket URLs.
 */
export function AuthProvider({ children }) {
  const [session, setSession] = useState(() => loadStoredSession());
  const [sessionNotice, setSessionNotice] = useState(null);

  const tokenRef = useRef(session?.token ?? null);
  tokenRef.current = session?.token ?? null;

  const clearSessionState = useCallback((notice = null) => {
    clearStoredSession();
    tokenRef.current = null;
    setSession(null);
    setSessionNotice(notice);
  }, []);

  useEffect(() => {
    configureApiAuth({
      getToken: () => tokenRef.current,
      onUnauthorized: (_error, context = {}) => {
        const failedToken =
          typeof context?.token === 'string' ? context.token.trim() : '';
        if (!tokenRef.current || !failedToken || tokenRef.current !== failedToken) {
          return;
        }
        clearSessionState('Your session expired. Please sign in again.');
      },
    });

    return () => {
      configureApiAuth();
    };
  }, [clearSessionState]);

  const applyAuthenticatedSession = useCallback((nextSession) => {
    if (!isTokenUsable(nextSession?.token)) {
      throw new ApiError({
        status: 500,
        code: 'INVALID_AUTH_RESPONSE',
        message: 'Received an expired or invalid session token from the server.',
      });
    }
    saveStoredSession(nextSession);
    tokenRef.current = nextSession.token;
    setSession(nextSession);
    setSessionNotice(null);
    return nextSession;
  }, []);

  const login = useCallback(
    async ({ email, password }) => {
      const nextSession = await loginRequest({ email, password });
      return applyAuthenticatedSession(nextSession);
    },
    [applyAuthenticatedSession]
  );

  const signup = useCallback(
    async ({ name, email, password }) => {
      const nextSession = await signupRequest({ name, email, password });
      return applyAuthenticatedSession(nextSession);
    },
    [applyAuthenticatedSession]
  );

  const logout = useCallback(() => {
    clearSessionState(null);
  }, [clearSessionState]);

  const clearSessionNotice = useCallback(() => {
    setSessionNotice(null);
  }, []);

  const value = useMemo(
    () => ({
      user: session?.user ?? null,
      token: session?.token ?? null,
      isAuthenticated: Boolean(session?.token && session?.user),
      sessionNotice,
      clearSessionNotice,
      login,
      signup,
      logout,
    }),
    [session, sessionNotice, clearSessionNotice, login, signup, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}

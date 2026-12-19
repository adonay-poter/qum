/**
 * Telegram OIDC login (authorization code flow with PKCE).
 *
 * 1. startTelegramOidcLogin() stores the PKCE verifier + state, then redirects
 *    to Telegram's authorization page.
 * 2. Telegram redirects back to /auth/callback?code=...&state=...
 * 3. consumeTelegramOidcCallback() validates the state and returns the code,
 *    which the backend exchanges for an id_token (client secret stays server-side).
 */

const OIDC_AUTH_URL = 'https://oauth.telegram.org/auth';
const STORAGE_KEY = 'qum.telegram.oidc.attempt';

export const TELEGRAM_CLIENT_ID = Number(import.meta.env.VITE_TELEGRAM_CLIENT_ID ?? '9056617241');

/** Redirect target registered in BotFather → Login Widget. */
export function getTelegramRedirectUri(): string {
  return `${window.location.origin}/auth/callback`;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomString(length = 48): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return base64UrlEncode(bytes).slice(0, length);
}

async function sha256(input: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return new Uint8Array(digest);
}

interface StoredAttempt {
  state: string;
  codeVerifier: string;
  createdAt: number;
}

export async function startTelegramOidcLogin(): Promise<void> {
  const codeVerifier = randomString(64);
  const state = randomString(32);
  const codeChallenge = base64UrlEncode(await sha256(codeVerifier));

  const attempt: StoredAttempt = { state, codeVerifier, createdAt: Date.now() };
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(attempt));

  const params = new URLSearchParams({
    client_id: String(TELEGRAM_CLIENT_ID),
    redirect_uri: getTelegramRedirectUri(),
    response_type: 'code',
    scope: 'openid profile telegram:bot_access',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  window.location.assign(`${OIDC_AUTH_URL}?${params.toString()}`);
}

export interface TelegramOidcCallback {
  code: string;
  codeVerifier: string;
}

/**
 * True when the current URL is a Telegram OIDC callback. /auth/callback is
 * shared with the email confirmation flow, so the app must not treat these
 * params as an email confirmation link.
 */
export function isTelegramOidcCallback(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.pathname.replace(/\/$/, '') !== '/auth/callback') return false;

  const params = new URLSearchParams(window.location.search);
  if (!params.get('code') || !params.get('state')) return false;

  return Boolean(sessionStorage.getItem(STORAGE_KEY));
}

/** Reads and validates the callback params, clearing them from the URL. */
export function consumeTelegramOidcCallback(): TelegramOidcCallback | { error: string } | null {
  if (window.location.pathname !== '/auth/callback') return null;

  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const state = params.get('state');
  const errorDescription = params.get('error_description') || params.get('error');

  // Never leave the code/state in the address bar.
  window.history.replaceState({}, '', '/');

  if (errorDescription) return { error: errorDescription };
  if (!code) return null;

  const rawAttempt = sessionStorage.getItem(STORAGE_KEY);
  sessionStorage.removeItem(STORAGE_KEY);
  if (!rawAttempt) return { error: 'Telegram login attempt not found. Please try again.' };

  let attempt: StoredAttempt;
  try {
    attempt = JSON.parse(rawAttempt) as StoredAttempt;
  } catch {
    return { error: 'Telegram login attempt is invalid. Please try again.' };
  }

  // 10 minute window for completing the login.
  if (Date.now() - attempt.createdAt > 10 * 60 * 1000) {
    return { error: 'Telegram login expired. Please try again.' };
  }
  if (!state || state !== attempt.state) {
    return { error: 'Telegram login state mismatch. Please try again.' };
  }

  return { code, codeVerifier: attempt.codeVerifier };
}

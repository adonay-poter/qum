import { useEffect, useState } from 'react';
import { signInWithTelegramIdToken } from '@/services/authService';

export interface TelegramLoginButtonProps {
  className?: string;
  onAuthSuccess?: () => void;
  onError?: (err: Error) => void;
}

/** Telegram bot/client id used for the OIDC login popup (public value). */
const TELEGRAM_CLIENT_ID = Number(import.meta.env.VITE_TELEGRAM_CLIENT_ID ?? '9056617241');

const TELEGRAM_LOGIN_SRC = 'https://telegram.org/js/telegram-login.js?3';

interface TelegramAuthResult {
  id_token?: string;
  user?: unknown;
  error?: string;
}

interface TelegramLoginSdk {
  auth: (
    options: {
      client_id: number;
      scope?: string[];
      nonce?: string;
      lang?: string;
    },
    callback: (result: TelegramAuthResult) => void
  ) => void;
}

declare global {
  interface Window {
    Telegram?: { Login?: TelegramLoginSdk };
  }
}

export function TelegramLoginButton({
  className = '',
  onAuthSuccess,
  onError,
}: TelegramLoginButtonProps) {
  const [sdkReady, setSdkReady] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (window.Telegram?.Login) {
      setSdkReady(true);
      return;
    }

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${TELEGRAM_LOGIN_SRC}"]`);
    let cancelled = false;

    const handleReady = () => {
      if (!cancelled) setSdkReady(Boolean(window.Telegram?.Login));
    };

    if (existing) {
      existing.addEventListener('load', handleReady);
      return () => {
        cancelled = true;
        existing.removeEventListener('load', handleReady);
      };
    }

    const script = document.createElement('script');
    script.src = TELEGRAM_LOGIN_SRC;
    script.async = true;
    script.addEventListener('load', handleReady);
    document.head.appendChild(script);

    return () => {
      cancelled = true;
      script.removeEventListener('load', handleReady);
    };
  }, []);

  const handleStartTelegramAuth = () => {
    const sdk = window.Telegram?.Login;
    if (!sdk) {
      onError?.(new Error('Telegram login is not available yet. Please try again.'));
      return;
    }

    const nonce =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : Math.random().toString(36).substring(2) + Date.now().toString(36);

    setLoading(true);

    // Must be called synchronously from the click so the popup is not blocked.
    sdk.auth(
      {
        client_id: TELEGRAM_CLIENT_ID,
        scope: ['profile', 'telegram:bot_access'],
        nonce,
        lang: 'en',
      },
      async (result) => {
        if (result?.error) {
          setLoading(false);
          onError?.(new Error(result.error));
          return;
        }

        if (!result?.id_token) {
          setLoading(false);
          onError?.(new Error('Telegram did not return an id_token'));
          return;
        }

        const { error } = await signInWithTelegramIdToken(result.id_token, nonce);
        setLoading(false);
        if (error) {
          onError?.(error);
        } else {
          onAuthSuccess?.();
        }
      }
    );
  };

  return (
    <button
      type="button"
      disabled={loading || !sdkReady}
      onClick={handleStartTelegramAuth}
      className={`w-full flex items-center justify-center gap-3 bg-[#24A1DE] hover:bg-[#1D8AC0] text-white px-5 py-3 text-body font-semibold transition-all disabled:opacity-50 ${className}`}
    >
      <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
        <path d="M12 0C5.37 0 0 5.37 0 12s5.37 12 12 12 12-5.37 12-12S18.63 0 12 0zm5.56 8.16l-2.02 9.53c-.15.68-.56.84-1.13.52l-3.1-2.28-1.5 1.44c-.17.17-.31.31-.64.31l.22-3.17 5.77-5.21c.25-.22-.05-.34-.39-.12l-7.14 4.5-3.07-.96c-.67-.21-.68-.67.14-.99l12.01-4.63c.56-.21 1.05.13.85.99z" />
      </svg>
      <span>{loading ? 'Signing in with Telegram…' : 'Login with Telegram'}</span>
    </button>
  );
}

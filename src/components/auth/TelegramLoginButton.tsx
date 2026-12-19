import { useState } from 'react';
import { startTelegramOidcLogin } from '@/lib/auth/telegramOidc';

export interface TelegramLoginButtonProps {
  className?: string;
  onError?: (err: Error) => void;
}

export function TelegramLoginButton({ className = '', onError }: TelegramLoginButtonProps) {
  const [loading, setLoading] = useState(false);

  const handleStartTelegramAuth = async () => {
    setLoading(true);
    try {
      // Redirects the whole page to Telegram's authorization page.
      await startTelegramOidcLogin();
    } catch (err: unknown) {
      setLoading(false);
      onError?.(err instanceof Error ? err : new Error('Telegram login failed'));
    }
  };

  return (
    <button
      type="button"
      disabled={loading}
      onClick={handleStartTelegramAuth}
      className={`w-full flex items-center justify-center gap-3 bg-[#24A1DE] hover:bg-[#1D8AC0] text-white px-5 py-3 text-body font-semibold transition-all disabled:opacity-50 ${className}`}
    >
      <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
        <path d="M12 0C5.37 0 0 5.37 0 12s5.37 12 12 12 12-5.37 12-12S18.63 0 12 0zm5.56 8.16l-2.02 9.53c-.15.68-.56.84-1.13.52l-3.1-2.28-1.5 1.44c-.17.17-.31.31-.64.31l.22-3.17 5.77-5.21c.25-.22-.05-.34-.39-.12l-7.14 4.5-3.07-.96c-.67-.21-.68-.67.14-.99l12.01-4.63c.56-.21 1.05.13.85.99z" />
      </svg>
      <span>{loading ? 'Opening Telegram…' : 'Login with Telegram'}</span>
    </button>
  );
}

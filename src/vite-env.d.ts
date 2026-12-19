/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string;
  readonly VITE_SUPABASE_ANON_KEY: string;
  readonly VITE_DEV_FAST_WAVE?: string;
  readonly VITE_AUTH_REDIRECT_URL?: string;
  readonly VITE_TELEGRAM_BOT_NAME?: string;
  readonly VITE_TELEGRAM_CLIENT_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

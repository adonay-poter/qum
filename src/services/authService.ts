import { supabase } from '@/lib/supabase';
import { getTelegramRedirectUri } from '@/lib/auth/telegramOidc';
import { remove } from '@/lib/storage/localStore';
import { STORAGE_KEYS } from '@/lib/storage/keys';
import { useProfileStore } from '@/stores/profileStore';
import { useCommitmentStore } from '@/stores/commitmentStore';
import { useWaveStore } from '@/stores/waveStore';

/** Authenticates with a Telegram OIDC authorization code via Supabase Edge Function */
export async function signInWithTelegramCode(code: string, codeVerifier: string) {
  const { data, error } = await supabase.functions.invoke<{
    session: { access_token: string; refresh_token: string };
    user: unknown;
  }>('telegram-oidc-auth', {
    body: {
      code,
      code_verifier: codeVerifier,
      redirect_uri: getTelegramRedirectUri(),
    },
  });

  if (error) {
    return { session: null, error: error instanceof Error ? error : new Error(error.message || 'Telegram authentication failed') };
  }

  if (!data?.session?.access_token || !data?.session?.refresh_token) {
    return { session: null, error: new Error('Invalid session response from Telegram auth service') };
  }

  const { data: sessionData, error: setSessionError } = await supabase.auth.setSession({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });

  if (setSessionError) {
    return { session: null, error: setSessionError };
  }

  return { session: sessionData.session, error: null };
}

/** Wipes session, Zustand memory, and user-scoped local caches. */
export async function secureSignOut(): Promise<void> {
  await supabase.auth.signOut();

  useWaveStore.getState().resetToIdle();
  useProfileStore.getState().clear();
  useCommitmentStore.getState().clear();

  remove(STORAGE_KEYS.PROFILE_CACHE);
  remove(STORAGE_KEYS.COMMITMENTS_CACHE);
  remove(STORAGE_KEYS.CRASH_REPORTS_OUTBOX);
  remove(STORAGE_KEYS.SYNC_QUEUE);
  remove(STORAGE_KEYS.ACTIVE_SESSION_LOCK);
  remove(STORAGE_KEYS.PENDING_RAGE_QUIT);
  remove(STORAGE_KEYS.NOTIFICATION_SCHEDULE);
}


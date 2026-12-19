import { createClient } from '@supabase/supabase-js';
import { supabase, supabaseUrl, supabaseAnonKey } from '@/lib/supabase';

export interface TelegramAuthSessionTokens {
  access_token: string;
  refresh_token: string;
}

/** Generates a unique telegram auth session code and creates a pending row in DB */
export async function createTelegramAuthSession(): Promise<string | null> {
  const sessionCode =
    Math.random().toString(36).substring(2, 15) +
    Math.random().toString(36).substring(2, 15);

  const { error } = await supabase
    .from('telegram_auth_sessions')
    .insert({
      session_code: sessionCode,
      status: 'pending',
    });

  if (error) {
    console.error('Error creating telegram auth session:', error);
    return null;
  }

  return sessionCode;
}

/**
 * Watches for session approval and triggers the callback once the webhook
 * function marks the row as 'approved' with fresh session tokens.
 *
 * Completion is driven by polling (every 2 seconds): the RLS select policy on
 * telegram_auth_sessions only exposes rows to requests carrying a matching
 * `x-session-code` header, and the Realtime channel cannot send custom
 * headers. The Realtime subscription is kept only as a best-effort fast path.
 */
export function subscribeToTelegramAuthSession(
  sessionCode: string,
  onApproved: (tokens: TelegramAuthSessionTokens) => void
): () => void {
  let isDone = false;

  const handleApproval = (tokens: TelegramAuthSessionTokens) => {
    if (isDone) return;
    isDone = true;
    cleanup();
    onApproved(tokens);
  };

  // REST-only client scoped to this session via the header the RLS policy checks.
  const sessionClient =
    supabaseUrl && supabaseAnonKey
      ? createClient(supabaseUrl, supabaseAnonKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: { headers: { 'x-session-code': sessionCode } },
        })
      : null;

  // 1. Supabase Realtime Subscription (best-effort fast path)
  const channel = supabase
    .channel(`telegram-auth-${sessionCode}`)
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'telegram_auth_sessions',
        filter: `session_code=eq.${sessionCode}`,
      },
      (payload) => {
        const row = payload.new as {
          status: string;
          access_token?: string;
          refresh_token?: string;
        };
        if (row?.status === 'approved' && row.access_token && row.refresh_token) {
          handleApproval({
            access_token: row.access_token,
            refresh_token: row.refresh_token,
          });
        }
      }
    )
    .subscribe();

  // 2. Polling every 2 seconds via the header-scoped client (reliable path)
  const pollInterval = setInterval(async () => {
    if (isDone || !sessionClient) return;
    const { data } = await sessionClient
      .from('telegram_auth_sessions')
      .select('status, access_token, refresh_token')
      .eq('session_code', sessionCode)
      .maybeSingle();

    if (data?.status === 'approved' && data.access_token && data.refresh_token) {
      handleApproval({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
      });
    }
  }, 2000);

  const cleanup = () => {
    isDone = true;
    clearInterval(pollInterval);
    void supabase.removeChannel(channel);
  };

  return cleanup;
}

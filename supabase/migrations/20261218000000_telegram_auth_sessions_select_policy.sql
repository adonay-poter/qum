-- Migration: add missing SELECT policy for Telegram bot auth sessions.
--
-- The production table (shared with other apps on this Supabase project) was
-- created with RLS enabled but without a SELECT policy, so the browser polling
-- fallback could never read the approved session row and Telegram login would
-- hang forever.
--
-- Read access is gated on a per-request header that only the holder of the
-- session code can supply, so nobody can dump other users' sessions or tokens.
-- Note: the Realtime channel cannot send custom headers, so client polling
-- (which can) is the reliable completion path.

drop policy if exists "Anyone can view telegram auth session by code"
  on public.telegram_auth_sessions;

create policy "Anyone can view telegram auth session by code"
  on public.telegram_auth_sessions
  for select
  using (
    session_code = current_setting('request.headers', true)::json->>'x-session-code'
  );

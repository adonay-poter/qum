const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const TELEGRAM_ISSUER = "https://oauth.telegram.org";
const TELEGRAM_JWKS_URL = "https://oauth.telegram.org/.well-known/jwks.json";
const DEFAULT_CLIENT_ID = "9056617241";

interface IdTokenClaims {
  iss: string;
  aud: string | string[];
  sub: string;
  iat?: number;
  exp?: number;
  nonce?: string;
  id?: number;
  name?: string;
  given_name?: string;
  family_name?: string;
  preferred_username?: string;
  picture?: string;
  phone_number?: string;
}

type Jwk = { kid?: string; kty: string; n: string; e: string };

let jwksCache: { keys: Jwk[] } | null = null;

async function getJwks(): Promise<{ keys: Jwk[] }> {
  if (!jwksCache) {
    const res = await fetch(TELEGRAM_JWKS_URL);
    if (!res.ok) throw new Error("Unable to fetch Telegram signing keys");
    jwksCache = await res.json();
  }
  return jwksCache!;
}

function base64UrlToBytes(input: string): Uint8Array {
  const base64 = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeJson<T>(bytes: Uint8Array): T {
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

async function verifySignature(token: string, jwk: Jwk): Promise<boolean> {
  const [headerB64, payloadB64, signatureB64] = token.split(".");
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  return crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64UrlToBytes(signatureB64),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`)
  );
}

async function verifyIdToken(token: string): Promise<IdTokenClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("Malformed id_token");

  const header = decodeJson<{ alg?: string; kid?: string }>(base64UrlToBytes(parts[0]));
  if (header.alg !== "RS256") throw new Error("Unsupported token algorithm");

  const jwks = await getJwks();
  const candidates = header.kid
    ? jwks.keys.filter((k) => k.kid === header.kid)
    : jwks.keys;

  for (const jwk of candidates) {
    if (await verifySignature(token, jwk)) {
      return decodeJson<IdTokenClaims>(base64UrlToBytes(parts[1]));
    }
  }
  throw new Error("Invalid token signature");
}

function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonError("Method not allowed", 405);
  }

  let body: {
    id_token?: string;
    nonce?: string;
    code?: string;
    code_verifier?: string;
    redirect_uri?: string;
  };
  try {
    body = await req.json();
  } catch {
    return jsonError("Invalid JSON request body", 400);
  }

  const clientId = Deno.env.get("TELEGRAM_OIDC_CLIENT_ID")?.trim() || DEFAULT_CLIENT_ID;

  let idToken = body.id_token;

  // Authorization code flow: exchange the code (and PKCE verifier) for an
  // id_token. The client secret never leaves the server.
  if (!idToken && body.code) {
    if (!body.code_verifier || !body.redirect_uri) {
      return jsonError("Missing code_verifier or redirect_uri", 400);
    }

    const expectedRedirect =
      Deno.env.get("TELEGRAM_OIDC_REDIRECT_URI")?.trim() ||
      "https://qum.ethiodeploy.com/auth/callback";
    const isLocalhostRedirect = /^http:\/\/localhost(:\d+)?\/auth\/callback$/.test(body.redirect_uri);
    if (body.redirect_uri !== expectedRedirect && !isLocalhostRedirect) {
      return jsonError("Invalid redirect_uri", 400);
    }

    const clientSecret = Deno.env.get("TELEGRAM_OIDC_CLIENT_SECRET")?.trim();
    if (!clientSecret) {
      return jsonError("Telegram OIDC client secret is not configured", 500);
    }

    const tokenRes = await fetch("https://oauth.telegram.org/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: body.code,
        redirect_uri: body.redirect_uri,
        client_id: clientId,
        code_verifier: body.code_verifier,
      }),
    });
    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData?.id_token) {
      console.error("Telegram code exchange failed:", tokenData);
      return jsonError(
        tokenData?.error_description || tokenData?.error || "Telegram code exchange failed",
        401
      );
    }
    idToken = tokenData.id_token;
  }

  if (!idToken) {
    return jsonError("Missing id_token or code", 400);
  }

  let claims: IdTokenClaims;
  try {
    claims = await verifyIdToken(idToken);
  } catch (e) {
    return jsonError(e instanceof Error ? e.message : "Invalid id_token", 401);
  }

  if (claims.iss !== TELEGRAM_ISSUER) {
    return jsonError("Invalid token issuer", 401);
  }

  const aud = Array.isArray(claims.aud) ? claims.aud.map(String) : [String(claims.aud)];
  if (!aud.includes(clientId)) {
    return jsonError("Invalid token audience", 401);
  }

  const now = Math.floor(Date.now() / 1000);
  if (!claims.exp || claims.exp < now) {
    return jsonError("Telegram login token has expired", 401);
  }
  if (claims.iat && claims.iat > now + 60) {
    return jsonError("Token issued in the future", 401);
  }
  if (body.nonce && claims.nonce !== body.nonce) {
    return jsonError("Nonce mismatch", 401);
  }

  const telegramUserId = Number(claims.id ?? claims.sub);
  if (!telegramUserId || Number.isNaN(telegramUserId)) {
    return jsonError("Missing Telegram user id in token", 400);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim();
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim();
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonError("Supabase environment variables (URL/SERVICE_ROLE_KEY) missing on server", 500);
  }

  const adminHeaders = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };

  const virtualEmail = `telegram_${telegramUserId}@telegram.qum`;
  const securePassword = `TgP@ss_${telegramUserId}_${serviceRoleKey.slice(0, 16)}`;
  const metadata = {
    telegram_id: telegramUserId,
    telegram_username: claims.preferred_username ?? null,
    first_name: claims.given_name ?? null,
    last_name: claims.family_name ?? null,
    display_name: claims.name ?? null,
    photo_url: claims.picture ?? null,
    phone: claims.phone_number ?? null,
    auth_provider: "telegram",
  };

  // Find or create the Supabase user for this Telegram account.
  let userId: string | null = null;

  const listUsersRes = await fetch(`${supabaseUrl}/auth/v1/admin/users?page=1&per_page=1000`, {
    headers: adminHeaders,
  });

  if (listUsersRes.ok) {
    const listData = await listUsersRes.json();
    const existing = listData?.users?.find(
      (u: any) =>
        u.email === virtualEmail ||
        String(u.user_metadata?.telegram_id) === String(telegramUserId)
    );
    if (existing) {
      userId = existing.id;
      await fetch(`${supabaseUrl}/auth/v1/admin/users/${userId}`, {
        method: "PUT",
        headers: adminHeaders,
        body: JSON.stringify({
          email_confirm: true,
          user_metadata: { ...existing.user_metadata, ...metadata },
        }),
      });
    }
  }

  if (!userId) {
    const createRes = await fetch(`${supabaseUrl}/auth/v1/admin/users`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        email: virtualEmail,
        password: securePassword,
        email_confirm: true,
        user_metadata: metadata,
      }),
    });
    const newUser = await createRes.json();
    if (!createRes.ok || !newUser?.id) {
      console.error("Telegram OIDC user creation failed:", newUser);
      return jsonError("Failed to create user account", 500);
    }
    userId = newUser.id;
  }

  // Mint a session for the user.
  let accessToken: string | null = null;
  let refreshToken: string | null = null;

  // Strategy A: magic link token hash.
  const linkRes = await fetch(`${supabaseUrl}/auth/v1/admin/generate_link`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ type: "magiclink", email: virtualEmail }),
  });
  const linkData = await linkRes.json();
  const tokenHash = linkData?.hashed_token || linkData?.properties?.hashed_token;

  if (linkRes.ok && tokenHash) {
    const otpRes = await fetch(`${supabaseUrl}/auth/v1/verify`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ type: "magiclink", token_hash: tokenHash }),
    });
    const otpData = await otpRes.json();
    if (otpRes.ok && otpData?.access_token) {
      accessToken = otpData.access_token;
      refreshToken = otpData.refresh_token;
    }
  }

  // Strategy B: password grant fallback.
  if (!accessToken || !refreshToken) {
    await fetch(`${supabaseUrl}/auth/v1/admin/users/${userId}`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ password: securePassword, email_confirm: true }),
    });

    const tokenRes = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ email: virtualEmail, password: securePassword }),
    });
    const tokenData = await tokenRes.json();
    if (tokenRes.ok && tokenData?.access_token) {
      accessToken = tokenData.access_token;
      refreshToken = tokenData.refresh_token;
    }
  }

  if (!accessToken || !refreshToken) {
    return jsonError("Failed to generate authentication session", 500);
  }

  return new Response(
    JSON.stringify({
      session: { access_token: accessToken, refresh_token: refreshToken },
      user: { id: userId, telegram_id: telegramUserId },
    }),
    { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
});

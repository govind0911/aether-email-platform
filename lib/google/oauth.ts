import { google, type Auth } from "googleapis";
import { SignJWT, jwtVerify } from "jose";
import { getEnv, googleRedirectUri } from "@/lib/env";

/**
 * Scopes are requested per purpose so each feature asks for the minimum.
 * Sign-in never requests Sheets or Gmail access. Later phases add incremental authorization.
 */
export const SCOPES = {
  login: ["openid", "email", "profile"],
  sheets: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  gmailSend: ["https://www.googleapis.com/auth/gmail.send"],
  gmailRead: ["https://www.googleapis.com/auth/gmail.readonly"],
} as const;

export const OAUTH_STATE_COOKIE = "aether_oauth";

export type OAuthPurpose = "login" | "sheets" | "gmail" | "gmail_read";

export function createOAuthClient(): Auth.OAuth2Client {
  const env = getEnv();
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new Error("Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.");
  }
  return new google.auth.OAuth2(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET, googleRedirectUri());
}

type FlowState = { state: string; verifier: string; purpose: OAuthPurpose; userId?: string };

function stateKey(): Uint8Array {
  return new TextEncoder().encode(getEnv().SESSION_SECRET);
}

/** Signs the CSRF state and PKCE verifier into a short-lived cookie value. */
export async function sealFlowState(flow: FlowState): Promise<string> {
  return new SignJWT({ ...flow })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(stateKey());
}

export async function openFlowState(token: string | undefined): Promise<FlowState | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, stateKey(), { algorithms: ["HS256"] });
    if (typeof payload.state === "string" && typeof payload.verifier === "string" && (payload.purpose === "login" || payload.purpose === "sheets" || payload.purpose === "gmail" || payload.purpose === "gmail_read")) {
      const userId = typeof payload.userId === "string" ? payload.userId : undefined;
      return { state: payload.state, verifier: payload.verifier, purpose: payload.purpose, ...(userId ? { userId } : {}) };
    }
    return null;
  } catch {
    return null;
  }
}

export async function buildLoginUrl(state: string): Promise<{ url: string; verifier: string }> {
  const client = createOAuthClient();
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  const url = client.generateAuthUrl({
    scope: [...SCOPES.login],
    state,
    prompt: "select_account",
    code_challenge: codeChallenge,
    code_challenge_method: "S256" as Auth.CodeChallengeMethod,
  });
  return { url, verifier: codeVerifier as string };
}

export type GoogleProfile = { sub: string; email: string; name?: string; picture?: string };

/** Exchanges the code and verifies the ID token. Rejects unverified email addresses. */
export async function completeLogin(code: string, verifier: string): Promise<GoogleProfile> {
  const client = createOAuthClient();
  const { tokens } = await client.getToken({ code, codeVerifier: verifier });
  if (!tokens.id_token) throw new Error("Google did not return an ID token");
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: getEnv().GOOGLE_CLIENT_ID });
  const p = ticket.getPayload();
  if (!p?.sub || !p.email) throw new Error("Google profile is missing required fields");
  if (!p.email_verified) throw new Error("Google account email is not verified");
  return { sub: p.sub, email: p.email.toLowerCase(), name: p.name, picture: p.picture };
}

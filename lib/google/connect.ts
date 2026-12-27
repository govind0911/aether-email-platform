import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import type { Auth } from "googleapis";
import { cookieOptions, getSessionUserId } from "@/lib/auth/session";
import { writeAudit } from "@/lib/database/audit";
import { saveGoogleConnection } from "@/lib/database/connections";
import { getEnv } from "@/lib/env";
import { OAUTH_STATE_COOKIE, SCOPES, createOAuthClient, sealFlowState, type OAuthPurpose } from "@/lib/google/oauth";

export type ConnectPurpose = Exclude<OAuthPurpose, "login">;

export class ConnectError extends Error {
  constructor(public code: "no_refresh_token" | "missing_scope" | "connect_failed", message: string) {
    super(message);
  }
}

const PURPOSES: Record<ConnectPurpose, { scopes: readonly string[]; page: string; okQuery: string; errQuery: (code: string) => string }> = {
  sheets: { scopes: SCOPES.sheets, page: "/sheets", okQuery: "connected=1", errQuery: (c) => `error=${c}` },
  gmail: { scopes: SCOPES.gmailSend, page: "/settings", okQuery: "gmail=connected", errQuery: (c) => `gmailError=${c}` },
  gmail_read: { scopes: SCOPES.gmailRead, page: "/settings", okQuery: "gmailRead=connected", errQuery: (c) => `gmailReadError=${c}` },
};

export const connectPage = (purpose: ConnectPurpose, query: string) => `${PURPOSES[purpose].page}?${query}`;
export const connectErrorQuery = (purpose: ConnectPurpose, code: string) => PURPOSES[purpose].errQuery(code);

/** Starts incremental authorization (minimum scope for the purpose) with offline access so workers can use the token later. */
export async function startConnect(purpose: ConnectPurpose, userId: string, loginHint: string): Promise<NextResponse> {
  const client = createOAuthClient();
  const state = randomBytes(24).toString("base64url");
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  const url = client.generateAuthUrl({
    scope: ["openid", "email", ...PURPOSES[purpose].scopes],
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    login_hint: loginHint,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: "S256" as Auth.CodeChallengeMethod,
  });
  const res = NextResponse.redirect(url);
  res.cookies.set(OAUTH_STATE_COOKIE, await sealFlowState({ state, verifier: codeVerifier as string, purpose, userId }), cookieOptions(600));
  return res;
}
export const startSheetsConnect = (userId: string, loginHint: string) => startConnect("sheets", userId, loginHint);

/** Exchanges the code and checks that Google really granted the needed scope and a refresh token. */
export async function completeConnect(purpose: ConnectPurpose, code: string, verifier: string) {
  const client = createOAuthClient();
  const { tokens } = await client.getToken({ code, codeVerifier: verifier });
  if (!tokens.refresh_token) {
    throw new ConnectError("no_refresh_token", "Google did not return a refresh token. Remove AETHER's access in your Google account and connect again.");
  }
  const scopes = (tokens.scope ?? "").split(/\s+/).filter(Boolean);
  if (!PURPOSES[purpose].scopes.every((s) => scopes.includes(s))) {
    throw new ConnectError("missing_scope", purpose === "gmail" ? "Gmail sending access was not granted." : purpose === "gmail_read" ? "Gmail read access was not granted." : "Google Sheets access was not granted.");
  }
  if (!tokens.id_token) throw new ConnectError("connect_failed", "Google did not return an ID token.");
  const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: getEnv().GOOGLE_CLIENT_ID });
  const p = ticket.getPayload();
  if (!p?.sub || !p.email) throw new ConnectError("connect_failed", "Google profile is missing required fields.");
  return { googleAccountId: p.sub, email: p.email.toLowerCase(), scopes, refreshToken: tokens.refresh_token };
}
export const completeSheetsConnect = (code: string, verifier: string) => completeConnect("sheets", code, verifier);

/** Callback branch for incremental authorization. Always redirects back to the page that started the flow. */
export async function handleConnectCallback(req: Request, flow: { purpose: ConnectPurpose; userId?: string; verifier: string }, code: string, ip: string): Promise<NextResponse> {
  const base = getEnv().APP_URL;
  const back = (query: string) => {
    const res = NextResponse.redirect(new URL(connectPage(flow.purpose, query), base));
    res.cookies.delete(OAUTH_STATE_COOKIE);
    return res;
  };
  const sessionUser = await getSessionUserId(req);
  if (!sessionUser || !flow.userId || sessionUser !== flow.userId) return back(connectErrorQuery(flow.purpose, "session_mismatch"));
  try {
    const result = await completeConnect(flow.purpose, code, flow.verifier);
    const conn = await saveGoogleConnection({ userId: sessionUser, ...result });
    await writeAudit({ userId: sessionUser, action: `google.${flow.purpose}_connected`, entityType: "GoogleConnection", entityId: conn.id, ip });
    return back(PURPOSES[flow.purpose].okQuery);
  } catch (err) {
    const code2 = err instanceof ConnectError ? err.code : "connect_failed";
    console.error(`[google-connect:${flow.purpose}] failed:`, (err as Error).message);
    await writeAudit({ userId: sessionUser, action: `google.${flow.purpose}_connect_failed`, metadata: { reason: code2 }, ip });
    return back(connectErrorQuery(flow.purpose, code2));
  }
}
export const handleSheetsCallback = (req: Request, flow: { userId?: string; verifier: string }, code: string, ip: string) => handleConnectCallback(req, { ...flow, purpose: "sheets" }, code, ip);

/**
 * Hub auth: opaque session cookies + optional OIDC (authorization code).
 * When config.auth is "off", callers treat everyone as unrestricted.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { OidcConfig } from "./config.js";
import type { HubStore, HubUser } from "./store.js";
import { anonymousPrincipal, type Principal } from "./acl.js";

export const SESSION_COOKIE = "hub_session";

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function setSessionCookie(
  res: ServerResponse,
  sessionId: string,
  opts?: { maxAgeSec?: number; secure?: boolean },
): void {
  const maxAgeSec = opts?.maxAgeSec ?? 30 * 24 * 60 * 60;
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(sessionId)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
  ];
  if (opts?.secure) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

export function clearSessionCookie(res: ServerResponse, secure = false): void {
  const parts = [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

export function principalFromUser(user: HubUser | undefined): Principal {
  if (!user) return anonymousPrincipal();
  return { userId: user.id, email: user.email, hubAdmin: user.hubAdmin };
}

export function userFromRequest(store: HubStore, req: IncomingMessage): HubUser | undefined {
  const cookies = parseCookies(req.headers.cookie);
  return store.sessionUser(cookies[SESSION_COOKIE]);
}

/** Sign a short-lived OIDC state / nonce blob. */
export function signState(secret: string, payload: Record<string, string>): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyState(secret: string, token: string): Record<string, string> | null {
  const i = token.lastIndexOf(".");
  if (i < 0) return null;
  const body = token.slice(0, i);
  const sig = token.slice(i + 1);
  const expect = createHmac("sha256", secret).update(body).digest("base64url");
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  try {
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<string, string>;
  } catch {
    return null;
  }
}

export function oidcAuthorizeUrl(oidc: OidcConfig, state: string): string {
  const u = new URL(oidc.issuer.replace(/\/$/, "") + "/authorize");
  // Generic OIDC; Google/Auth0 also accept this. Prefer discovery in production — kept simple here.
  if (oidc.issuer.includes("accounts.google.com")) {
    u.href = "https://accounts.google.com/o/oauth2/v2/auth";
  }
  u.searchParams.set("client_id", oidc.clientId);
  u.searchParams.set("redirect_uri", oidc.redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", oidc.scopes ?? "openid email profile");
  u.searchParams.set("state", state);
  return u.toString();
}

export async function oidcExchangeCode(
  oidc: OidcConfig,
  code: string,
): Promise<{ sub: string; email: string; name?: string }> {
  const tokenUrl = oidc.tokenUrl ?? guessTokenUrl(oidc.issuer);
  const userInfoUrl = oidc.userInfoUrl ?? guessUserInfoUrl(oidc.issuer);

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: oidc.redirectUri,
    client_id: oidc.clientId,
    client_secret: oidc.clientSecret,
  });
  const tokRes = await fetch(tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body,
  });
  if (!tokRes.ok) {
    const t = await tokRes.text();
    throw new Error(`OIDC token exchange failed (${tokRes.status}): ${t.slice(0, 200)}`);
  }
  const tok = (await tokRes.json()) as { access_token?: string; id_token?: string };
  if (!tok.access_token) throw new Error("OIDC token response missing access_token");

  const uiRes = await fetch(userInfoUrl, {
    headers: { authorization: `Bearer ${tok.access_token}`, accept: "application/json" },
  });
  if (!uiRes.ok) {
    const t = await uiRes.text();
    throw new Error(`OIDC userinfo failed (${uiRes.status}): ${t.slice(0, 200)}`);
  }
  const ui = (await uiRes.json()) as { sub?: string; email?: string; name?: string; preferred_username?: string };
  const sub = ui.sub;
  const email = ui.email || ui.preferred_username;
  if (!sub || !email) throw new Error("OIDC userinfo missing sub/email");
  return { sub: `${oidc.issuer}|${sub}`, email, ...(ui.name ? { name: ui.name } : {}) };
}

function guessTokenUrl(issuer: string): string {
  if (issuer.includes("accounts.google.com")) return "https://oauth2.googleapis.com/token";
  return issuer.replace(/\/$/, "") + "/token";
}

function guessUserInfoUrl(issuer: string): string {
  if (issuer.includes("accounts.google.com")) return "https://openidconnect.googleapis.com/v1/userinfo";
  return issuer.replace(/\/$/, "") + "/userinfo";
}

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import { normalizeEmail, type Audience, type ShareGrant } from "./acl.js";
import {
  clearSessionCookie,
  oidcExchangeCode,
  parseCookies,
  principalFromUser,
  SESSION_COOKIE,
  setSessionCookie,
  signState,
  userFromRequest,
  verifyState,
} from "./auth.js";
import { BRIDGE_API, newBridgeToken, parseBridgeJson } from "./bridgeProtocol.js";
import { bridgePlaceholderUrl, type RecorderConfig } from "./config.js";
import type { Hub } from "./hub.js";
import {
  grantsToScopeByRecorder,
  peopleFromGrants,
  rebuildGrantsForRecorder,
  type PersonSharing,
  type RecorderScope,
  type ScopeByRecorder,
} from "./sharingTree.js";
import type { HubStore } from "./store.js";
import { recorderWsUrl, slugId } from "./urls.js";

const PUBLIC = join(fileURLToPath(new URL(".", import.meta.url)), "..", "public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function startServer(hub: Hub, host: string, port: number) {
  const server = createServer((req, res) => {
    void handleHttp(hub, hub.store, req, res);
  });
  const wss = new WebSocketServer({ noServer: true });
  const bridgeWss = new WebSocketServer({ noServer: true });
  wss.on("connection", (ws, req) => attachClient(hub, hub.store, ws, req));
  bridgeWss.on("connection", (ws) => attachBridge(hub, ws));

  server.on("upgrade", (req, socket, head) => {
    const path = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`).pathname;
    if (path === "/ws") {
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
      return;
    }
    if (path === "/bridge") {
      bridgeWss.handleUpgrade(req, socket, head, (ws) => bridgeWss.emit("connection", ws, req));
      return;
    }
    socket.destroy();
  });

  server.listen(port, host, () => {
    console.log(`liveconsole-hub  http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}/`);
    console.log(`  listen:  /`);
    console.log(`  admin:   /admin`);
    console.log(`  setup:   /docs`);
    console.log(`  bridge:  /bridge`);
    console.log(`  invite:  /invite/:token`);
    console.log(`  health:  /health`);
    console.log(`  auth:    ${hub.config.auth}`);
  });

  return { server, wss, bridgeWss };
}

async function handleHttp(hub: Hub, store: HubStore, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const path = url.pathname;

  try {
    if (req.method === "GET" && path === "/health") {
      // With auth on, don't advertise instance names/URLs on a public health check.
      json(res, 200, hub.health({ includeRecorders: !hub.aclEnabled }));
      return;
    }

    if (path.startsWith("/auth/")) {
      await handleAuth(hub, store, req, res, path, url);
      return;
    }

    if (req.method === "GET" && path === "/api/me") {
      const user = userFromRequest(store, req);
      json(res, 200, {
        auth: hub.config.auth,
        user: user
          ? { id: user.id, email: user.email, name: user.name, hubAdmin: user.hubAdmin }
          : null,
      });
      return;
    }

    if (req.method === "GET" && path === "/api/users") {
      // Full user directory is hub-admin only — sharing uses typed emails, not a picker.
      requireHubAdmin(hub, store, req);
      json(res, 200, {
        users: store.listUsers().map((u) => ({ id: u.id, email: u.email, name: u.name })),
      });
      return;
    }

    if (path.startsWith("/api/me/presets")) {
      await handlePresets(hub, store, req, res, path);
      return;
    }

    if (req.method === "GET" && path === "/catalog") {
      const principal = principalFromUser(userFromRequest(store, req));
      json(res, 200, { version: hub.health().catalogVersion, ...hub.catalogFor(principal) });
      return;
    }

    if (path === "/api/admin/catalog" || path === "/api/sharing") {
      await handleSharingApi(hub, store, req, res, path);
      return;
    }

    if (path === "/api/recorders" || path.startsWith("/api/recorders/")) {
      const callProxy = /^\/api\/recorders\/([^/]+)\/calls\/(.+)\.(wav|m4a|json)$/.exec(path);
      if (callProxy && req.method === "GET") {
        const principal = principalFromUser(userFromRequest(store, req));
        // Path doesn't encode system/tg; allow if the user has any access on that recorder.
        const recId = decodeURIComponent(callProxy[1]);
        const cat = hub.catalogFor(principal);
        if (hub.aclEnabled && !cat.recorders.some((r) => r.id === recId)) {
          json(res, 403, { error: "not allowed" });
          return;
        }
        await proxyCallFile(hub, recId, callProxy[2].split("/").map(decodeURIComponent).join("/"), callProxy[3], res);
        return;
      }
      const grantsPath = /^\/api\/recorders\/([^/]+)\/grants$/.exec(path);
      if (grantsPath) {
        await handleGrants(hub, store, req, res, decodeURIComponent(grantsPath[1]));
        return;
      }
      const inviteDel = /^\/api\/recorders\/([^/]+)\/invites\/([^/]+)$/.exec(path);
      if (inviteDel) {
        await handleRecorderInvite(
          hub,
          store,
          req,
          res,
          decodeURIComponent(inviteDel[1]),
          decodeURIComponent(inviteDel[2]),
        );
        return;
      }
      const invitesPath = /^\/api\/recorders\/([^/]+)\/invites$/.exec(path);
      if (invitesPath) {
        await handleRecorderInvites(hub, store, req, res, decodeURIComponent(invitesPath[1]));
        return;
      }
      await handleRecordersApi(hub, store, req, res, path);
      return;
    }

    const inviteClaim = /^\/invite\/([^/]+)$/.exec(path);
    if (inviteClaim && req.method === "GET") {
      await handleInviteClaim(hub, store, req, res, decodeURIComponent(inviteClaim[1]));
      return;
    }

    if (req.method === "GET") {
      serveStatic(res, path);
      return;
    }
    res.writeHead(405).end("method not allowed\n");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = msg === "sign in required" || msg === "forbidden" ? (msg === "forbidden" ? 403 : 401) : 400;
    json(res, status, { error: msg });
  }
}

function requireAuthOn(hub: Hub, store: HubStore, req: IncomingMessage) {
  if (!hub.aclEnabled) return;
  if (!userFromRequest(store, req)) throw new Error("sign in required");
}

function requireHubAdmin(hub: Hub, store: HubStore, req: IncomingMessage) {
  if (!hub.aclEnabled) return; // open LAN: anyone may administer
  const user = userFromRequest(store, req);
  if (!user) throw new Error("sign in required");
  if (!user.hubAdmin) throw new Error("forbidden");
}

async function handleAuth(
  hub: Hub,
  store: HubStore,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  url: URL,
): Promise<void> {
  if (hub.config.auth !== "oidc" || !hub.config.oidc) {
    if (req.method === "GET" && path === "/auth/login") {
      res.writeHead(302, { Location: "/" }).end();
      return;
    }
    json(res, 400, { error: "auth is off" });
    return;
  }
  const oidc = hub.config.oidc;

  if (req.method === "GET" && path === "/auth/login") {
    const next = url.searchParams.get("next") || "/";
    const state = signState(store.sessionSecret, { next, t: String(Date.now()) });
    const authorize =
      oidc.authorizeUrl ||
      (oidc.issuer.includes("accounts.google.com")
        ? "https://accounts.google.com/o/oauth2/v2/auth"
        : oidc.issuer.replace(/\/$/, "") + "/authorize");
    const dest = new URL(authorize);
    dest.searchParams.set("client_id", oidc.clientId);
    dest.searchParams.set("redirect_uri", oidc.redirectUri);
    dest.searchParams.set("response_type", "code");
    dest.searchParams.set("scope", oidc.scopes ?? "openid email profile");
    dest.searchParams.set("state", state);
    // Google: stable refresh-capable consent; harmless for other IdPs that ignore it.
    if (oidc.issuer.includes("accounts.google.com")) {
      dest.searchParams.set("access_type", "online");
      dest.searchParams.set("include_granted_scopes", "true");
      dest.searchParams.set("prompt", "select_account");
    }
    res.writeHead(302, { Location: dest.toString() }).end();
    return;
  }

  if (req.method === "GET" && path === "/auth/callback") {
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state") || "";
    const parsed = verifyState(store.sessionSecret, state);
    if (!code || !parsed) {
      json(res, 400, { error: "invalid OIDC callback" });
      return;
    }
    const profile = await oidcExchangeCode(oidc, code);
    const user = store.upsertOidcUser({
      sub: profile.sub,
      email: profile.email,
      name: profile.name,
      adminEmails: hub.config.admins,
    });
    const sid = store.createSession(user.id);
    const secure = oidc.redirectUri.startsWith("https:");
    setSessionCookie(res, sid, { secure });
    const next = parsed.next && parsed.next.startsWith("/") ? parsed.next : "/";
    res.writeHead(302, { Location: next }).end();
    return;
  }

  if ((req.method === "POST" || req.method === "GET") && path === "/auth/logout") {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[SESSION_COOKIE]) store.destroySession(cookies[SESSION_COOKIE]);
    const secure = !!hub.config.oidc?.redirectUri.startsWith("https:");
    clearSessionCookie(res, secure);
    if (req.method === "GET") {
      res.writeHead(302, { Location: "/" }).end();
      return;
    }
    json(res, 200, { ok: true });
    return;
  }

  res.writeHead(404).end("not found\n");
}

async function handlePresets(
  hub: Hub,
  store: HubStore,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
): Promise<void> {
  if (!hub.aclEnabled) {
    json(res, 400, { error: "presets sync requires auth" });
    return;
  }
  const user = userFromRequest(store, req);
  if (!user) {
    json(res, 401, { error: "sign in required" });
    return;
  }

  if (req.method === "GET" && path === "/api/me/presets") {
    json(res, 200, { presets: store.listPresets(user.id) });
    return;
  }

  if (req.method === "PUT" && path === "/api/me/presets") {
    const body = await readJson(req);
    const name = String(body.name ?? "").trim();
    const layout = body.layout;
    const row = store.savePreset(user.id, name, layout);
    json(res, 200, { preset: row });
    return;
  }

  const del = /^\/api\/me\/presets\/([^/]+)$/.exec(path);
  if (del && req.method === "DELETE") {
    const name = decodeURIComponent(del[1]);
    if (!store.deletePreset(user.id, name)) {
      json(res, 404, { error: "not found" });
      return;
    }
    json(res, 200, { ok: true });
    return;
  }

  res.writeHead(405).end("method not allowed\n");
}

function requireOwnerOrAdmin(hub: Hub, store: HubStore, req: IncomingMessage, recorderId: string) {
  if (!hub.aclEnabled) return userFromRequest(store, req) ?? null;
  const user = userFromRequest(store, req);
  if (!user) throw new Error("sign in required");
  if (hub.isOwner(recorderId, user.id) || user.hubAdmin) return user;
  const rec = hub.config.recorders.find((r) => r.id === recorderId);
  if (user.hubAdmin && rec && !rec.ownerId) {
    hub.upsertRecorder({ ...rec, ownerId: user.id });
    return user;
  }
  throw new Error("forbidden");
}

/** Recorders whose sharing the caller may edit (owner, or hub admin on orphan). */
function sharingEditableRecorders(hub: Hub, store: HubStore, req: IncomingMessage): RecorderConfig[] {
  const all = hub.config.recorders;
  if (!hub.aclEnabled) return [...all];
  const user = userFromRequest(store, req);
  if (!user) throw new Error("sign in required");
  return all.filter((r) => {
    if (r.ownerId === user.id) return true;
    return user.hubAdmin && !r.ownerId;
  });
}

function parseRecorderScope(raw: unknown, label: string): RecorderScope {
  if (!raw || typeof raw !== "object") throw new Error(`${label} must be an object`);
  const o = raw as Record<string, unknown>;
  const systems = Array.isArray(o.systems) ? o.systems.map((s) => String(s)).filter(Boolean) : [];
  const talkgroups = Array.isArray(o.talkgroups)
    ? o.talkgroups.map((t, i) => {
        if (!t || typeof t !== "object") throw new Error(`${label}.talkgroups[${i}] required`);
        const T = t as Record<string, unknown>;
        const system = String(T.system ?? "");
        const talkgroup = Number(T.talkgroup);
        if (!system || !Number.isInteger(talkgroup)) throw new Error(`${label}.talkgroups[${i}] needs system + talkgroup`);
        return { system, talkgroup };
      })
    : [];
  return { systems, talkgroups };
}

function parseScopeByRecorder(raw: unknown, label: string, allowed: Set<string>): ScopeByRecorder {
  if (raw == null) return {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${label} must be an object`);
  const out: ScopeByRecorder = {};
  for (const [recorderId, scope] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowed.has(recorderId)) throw new Error(`${label}: unknown or forbidden recorder "${recorderId}"`);
    out[recorderId] = parseRecorderScope(scope, `${label}.${recorderId}`);
  }
  return out;
}

async function handleSharingApi(
  hub: Hub,
  store: HubStore,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
): Promise<void> {
  const editable = sharingEditableRecorders(hub, store, req);
  const allowedIds = new Set(editable.map((r) => r.id));

  if (req.method === "GET" && path === "/api/admin/catalog") {
    const cat = hub.catalogForRecorders([...allowedIds]);
    // Ensure every editable recorder appears even if not yet in the live catalog.
    const seen = new Set(cat.recorders.map((r) => r.id));
    for (const r of editable) {
      if (seen.has(r.id)) continue;
      cat.recorders.push({
        id: r.id,
        ...(r.label ? { label: r.label } : {}),
        connected: false,
        capabilities: [],
      });
    }
    cat.recorders.sort((a, b) => a.id.localeCompare(b.id));
    json(res, 200, { version: hub.health().catalogVersion, ...cat });
    return;
  }

  if (path !== "/api/sharing") {
    res.writeHead(405).end("method not allowed\n");
    return;
  }

  if (req.method === "GET") {
    const grants = store.allGrants().filter((g) => allowedIds.has(g.recorderId));
    const invites = editable.flatMap((r) =>
      store.listInvites(r.id).filter((i) => !i.claimedAt && !i.revokedAt && i.expiresAt > Date.now()),
    );
    json(res, 200, {
      recorders: editable.map((r) => ({
        id: r.id,
        label: r.label ?? r.id,
        ownerId: r.ownerId ?? null,
      })),
      public: grantsToScopeByRecorder(grants, "public"),
      loggedIn: grantsToScopeByRecorder(grants, "logged_in"),
      people: peopleFromGrants(grants),
      invites: invites.map((i) => invitePublic(i, req, hub)),
    });
    return;
  }

  if (req.method === "PUT") {
    const body = await readJson(req);
    const publicScopes = parseScopeByRecorder(body.public, "public", allowedIds);
    const loggedInScopes = parseScopeByRecorder(body.loggedIn, "loggedIn", allowedIds);
    const peopleRaw = Array.isArray(body.people) ? body.people : [];
    const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const people: PersonSharing[] = peopleRaw.map((p, i) => {
      if (!p || typeof p !== "object") throw new Error(`people[${i}] must be an object`);
      const P = p as Record<string, unknown>;
      const email = normalizeEmail(String(P.email ?? ""));
      if (!email || !emailRe.test(email)) throw new Error(`people[${i}]: bad email`);
      const label = typeof P.label === "string" ? P.label.trim() : "";
      const scopes = parseScopeByRecorder(P.scopes, `people[${i}].scopes`, allowedIds);
      return { email, label, scopes };
    });
    // Dedupe by email (last wins).
    const byEmail = new Map<string, PersonSharing>();
    for (const p of people) byEmail.set(p.email, p);
    const peopleList = [...byEmail.values()];

    for (const rec of editable) {
      // Claiming an orphan when a hub admin saves sharing.
      if (hub.aclEnabled) {
        const user = userFromRequest(store, req);
        if (user && !rec.ownerId && user.hubAdmin) {
          hub.upsertRecorder({ ...rec, ownerId: user.id });
        }
      }
      const grants = rebuildGrantsForRecorder(
        rec.id,
        publicScopes[rec.id],
        loggedInScopes[rec.id],
        peopleList,
      );
      store.setGrants(rec.id, grants.map((g) => ({ ...g, id: g.id || randomUUID() })));
    }
    hub.pushCatalogs();
    const grants = store.allGrants().filter((g) => allowedIds.has(g.recorderId));
    json(res, 200, {
      public: grantsToScopeByRecorder(grants, "public"),
      loggedIn: grantsToScopeByRecorder(grants, "logged_in"),
      people: peopleFromGrants(grants),
    });
    return;
  }

  res.writeHead(405).end("method not allowed\n");
}

function publicOrigin(req: IncomingMessage, hub: Hub): string {
  const fromOidc = hub.config.oidc?.redirectUri?.trim();
  if (fromOidc) {
    try {
      return new URL(fromOidc).origin;
    } catch {
      /* fall through */
    }
  }
  const host = req.headers.host ?? "localhost";
  const fwd = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim();
  const proto = fwd || "http";
  return `${proto}://${host}`;
}

function invitePublic(
  inv: {
    token: string;
    recorderId: string;
    createdAt: number;
    expiresAt: number;
    claimedAt: number | null;
    claimedBy: string | null;
    claimedEmail: string | null;
    revokedAt: number | null;
    label: string;
    systems: string[];
    talkgroups: { system: string; talkgroup: number }[];
  },
  req: IncomingMessage,
  hub: Hub,
) {
  const pending = !inv.claimedAt && !inv.revokedAt && inv.expiresAt > Date.now();
  const scope =
    inv.systems.length === 0 && inv.talkgroups.length === 0
      ? "whole instance"
      : [
          ...inv.systems.map((s) => `system:${s}`),
          ...inv.talkgroups.map((t) => `${t.system}:${t.talkgroup}`),
        ].join(", ");
  return {
    token: inv.token,
    recorderId: inv.recorderId,
    url: `${publicOrigin(req, hub)}/invite/${inv.token}`,
    createdAt: inv.createdAt,
    expiresAt: inv.expiresAt,
    claimedAt: inv.claimedAt,
    claimedBy: inv.claimedBy,
    claimedEmail: inv.claimedEmail,
    revokedAt: inv.revokedAt,
    label: inv.label,
    systems: inv.systems,
    talkgroups: inv.talkgroups,
    scope,
    pending,
    status: inv.revokedAt
      ? "revoked"
      : inv.claimedAt
        ? "claimed"
        : inv.expiresAt <= Date.now()
          ? "expired"
          : "pending",
  };
}

async function handleRecorderInvites(
  hub: Hub,
  store: HubStore,
  req: IncomingMessage,
  res: ServerResponse,
  recorderId: string,
): Promise<void> {
  if (!hub.config.recorders.some((r) => r.id === recorderId)) {
    json(res, 404, { error: "recorder not found" });
    return;
  }
  if (!hub.aclEnabled) {
    json(res, 400, { error: "invites require auth (oidc)" });
    return;
  }

  if (req.method === "GET") {
    requireOwnerOrAdmin(hub, store, req, recorderId);
    json(res, 200, {
      invites: store.listInvites(recorderId).map((i) => invitePublic(i, req, hub)),
    });
    return;
  }

  if (req.method === "POST") {
    const user = requireOwnerOrAdmin(hub, store, req, recorderId);
    if (!user) throw new Error("sign in required");
    const body = await readJson(req);
    const systems = Array.isArray(body.systems) ? body.systems.map((s) => String(s)).filter(Boolean) : [];
    const talkgroups = Array.isArray(body.talkgroups)
      ? body.talkgroups.map((t) => {
          if (!t || typeof t !== "object") throw new Error("talkgroup row required");
          const T = t as Record<string, unknown>;
          const system = String(T.system ?? "");
          const talkgroup = Number(T.talkgroup);
          if (!system || !Number.isInteger(talkgroup)) throw new Error("talkgroup needs system + talkgroup");
          return { system, talkgroup };
        })
      : [];
    const label = typeof body.label === "string" ? body.label.trim() : "";
    const inv = store.createInvite({ recorderId, createdBy: user.id, label, systems, talkgroups });
    json(res, 201, { invite: invitePublic(inv, req, hub) });
    return;
  }

  res.writeHead(405).end("method not allowed\n");
}

async function handleRecorderInvite(
  hub: Hub,
  store: HubStore,
  req: IncomingMessage,
  res: ServerResponse,
  recorderId: string,
  token: string,
): Promise<void> {
  if (!hub.config.recorders.some((r) => r.id === recorderId)) {
    json(res, 404, { error: "recorder not found" });
    return;
  }
  if (!hub.aclEnabled) {
    json(res, 400, { error: "invites require auth (oidc)" });
    return;
  }
  if (req.method !== "DELETE") {
    res.writeHead(405).end("method not allowed\n");
    return;
  }
  const user = requireOwnerOrAdmin(hub, store, req, recorderId);
  if (!user) throw new Error("sign in required");
  const inv = store.getInvite(token);
  if (!inv || inv.recorderId !== recorderId) {
    json(res, 404, { error: "invite not found" });
    return;
  }
  const rec = hub.config.recorders.find((r) => r.id === recorderId);
  const ok = store.revokeInvite(token, user, rec?.ownerId);
  if (!ok) {
    json(res, 400, { error: "invite cannot be revoked" });
    return;
  }
  json(res, 200, { ok: true });
}

function inviteErrorPage(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title}</title>
<link rel="stylesheet" href="/styles.css"/></head>
<body><div class="wrap">
<header class="app"><h1>Live Console Hub</h1><nav><a href="/">Listen</a></nav></header>
<p class="lead">${body}</p>
<p><a class="btn primary" href="/">Go to Listen</a></p>
</div></body></html>`;
}

async function handleInviteClaim(
  hub: Hub,
  store: HubStore,
  req: IncomingMessage,
  res: ServerResponse,
  token: string,
): Promise<void> {
  if (!hub.aclEnabled) {
    res.writeHead(400, { "content-type": "text/html; charset=utf-8" }).end(
      inviteErrorPage("Invites unavailable", "This hub is not using sign-in; invite links are disabled."),
    );
    return;
  }

  const inv = store.getInvite(token);
  if (!inv || inv.revokedAt || inv.expiresAt <= Date.now()) {
    res.writeHead(410, { "content-type": "text/html; charset=utf-8" }).end(
      inviteErrorPage("Invite unavailable", "This invite link is invalid, expired, or was revoked."),
    );
    return;
  }
  if (inv.claimedAt) {
    res.writeHead(410, { "content-type": "text/html; charset=utf-8" }).end(
      inviteErrorPage("Invite already used", "This single-use invite has already been claimed."),
    );
    return;
  }
  if (!hub.config.recorders.some((r) => r.id === inv.recorderId)) {
    res.writeHead(404, { "content-type": "text/html; charset=utf-8" }).end(
      inviteErrorPage("Invite unavailable", "This invite link is no longer valid."),
    );
    return;
  }

  const user = userFromRequest(store, req);
  if (!user) {
    const next = `/invite/${encodeURIComponent(token)}`;
    res.writeHead(302, { Location: `/auth/login?next=${encodeURIComponent(next)}` }).end();
    return;
  }

  try {
    store.claimInvite(token, user);
    hub.pushCatalogs();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const nice =
      msg === "invite already used"
        ? "This single-use invite has already been claimed."
        : msg === "invite expired"
          ? "This invite link has expired."
          : msg === "invite revoked"
            ? "This invite link was revoked."
            : "This invite link is no longer valid.";
    res.writeHead(410, { "content-type": "text/html; charset=utf-8" }).end(
      inviteErrorPage("Invite unavailable", nice),
    );
    return;
  }

  res.writeHead(302, { Location: "/" }).end();
}

async function handleGrants(
  hub: Hub,
  store: HubStore,
  req: IncomingMessage,
  res: ServerResponse,
  recorderId: string,
): Promise<void> {
  if (!hub.config.recorders.some((r) => r.id === recorderId)) {
    json(res, 404, { error: "recorder not found" });
    return;
  }

  if (req.method === "GET") {
    // Owners and hub admins can read; when auth off, anyone.
    if (hub.aclEnabled) {
      const user = userFromRequest(store, req);
      if (!user) throw new Error("sign in required");
      if (!user.hubAdmin && !hub.isOwner(recorderId, user.id)) throw new Error("forbidden");
    }
    json(res, 200, { grants: grantsForAdmin(store, recorderId) });
    return;
  }

  if (req.method === "PUT") {
    // Only the instance owner may change sharing (not hub admins) — except claiming
    // an orphan recorder (no ownerId yet) as a hub admin after turning auth on.
    if (hub.aclEnabled) {
      const user = userFromRequest(store, req);
      if (!user) throw new Error("sign in required");
      if (!hub.isOwner(recorderId, user.id)) {
        const rec = hub.config.recorders.find((r) => r.id === recorderId);
        if (user.hubAdmin && rec && !rec.ownerId) {
          hub.upsertRecorder({ ...rec, ownerId: user.id });
        } else {
          throw new Error("forbidden");
        }
      }
    }
    const body = await readJson(req);
    const raw = Array.isArray(body.grants) ? body.grants : [];
    const grants = raw.map((g, i) => parseGrant(g, recorderId, i));
    store.setGrants(recorderId, grants);
    hub.pushCatalogs();
    json(res, 200, { grants: grantsForAdmin(store, recorderId) });
    return;
  }

  res.writeHead(405).end("method not allowed\n");
}

/**
 * Admin view: one row per email for users grants (split legacy multi-email rows).
 * Resolve legacy userIds to emails without exposing a directory elsewhere.
 */
function grantsForAdmin(store: HubStore, recorderId: string): ShareGrant[] {
  const out: ShareGrant[] = [];
  for (const g of store.grantsFor(recorderId)) {
    if (g.audience !== "users") {
      out.push({ ...g, emails: [], userIds: [], label: g.label ?? "" });
      continue;
    }
    const emails = new Set(g.emails.map((e) => e.trim().toLowerCase()).filter(Boolean));
    for (const id of g.userIds) {
      const u = store.userById(id);
      if (u?.email) emails.add(u.email.trim().toLowerCase());
    }
    const list = [...emails].sort();
    if (list.length <= 1) {
      out.push({ ...g, emails: list, userIds: [], label: g.label ?? "" });
      continue;
    }
    // Split legacy multi-email grants so the UI is one person per row.
    for (const email of list) {
      out.push({
        ...g,
        id: randomUUID(),
        emails: [email],
        userIds: [],
        label: g.label ?? "",
      });
    }
  }
  return out;
}

function parseGrant(raw: unknown, recorderId: string, index: number): ShareGrant {
  if (!raw || typeof raw !== "object") throw new Error(`grants[${index}] must be an object`);
  const g = raw as Record<string, unknown>;
  const audience = g.audience as Audience;
  if (audience !== "public" && audience !== "logged_in" && audience !== "users") {
    throw new Error(`grants[${index}].audience must be public|logged_in|users`);
  }
  const systems = Array.isArray(g.systems) ? g.systems.map((s) => String(s)).filter(Boolean) : [];
  const talkgroups = Array.isArray(g.talkgroups)
    ? g.talkgroups.map((t) => {
        if (!t || typeof t !== "object") throw new Error("talkgroup row required");
        const T = t as Record<string, unknown>;
        const system = String(T.system ?? "");
        const talkgroup = Number(T.talkgroup);
        if (!system || !Number.isInteger(talkgroup)) throw new Error("talkgroup needs system + talkgroup");
        return { system, talkgroup };
      })
    : [];
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const emails = Array.isArray(g.emails)
    ? [
        ...new Set(
          g.emails
            .map((e) => String(e).trim().toLowerCase())
            .filter((e) => {
              if (!e) return false;
              if (!emailRe.test(e)) throw new Error(`grants[${index}]: bad email "${e}"`);
              return true;
            }),
        ),
      ]
    : [];
  const label = typeof g.label === "string" ? g.label.trim() : "";
  if (audience === "users") {
    if (emails.length !== 1) {
      throw new Error(`grants[${index}]: each person grant needs exactly one email`);
    }
  }
  return {
    id: typeof g.id === "string" && g.id ? g.id : randomUUID(),
    recorderId,
    audience,
    systems,
    talkgroups,
    emails: audience === "users" ? emails : [],
    userIds: [],
    label: audience === "users" ? label : "",
  };
}

async function handleRecordersApi(
  hub: Hub,
  store: HubStore,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
): Promise<void> {
  if (req.method === "GET" && path === "/api/recorders") {
    // Auth on ⇒ sign-in required; each user only sees their own instances (hub admins see all).
    if (hub.aclEnabled) {
      requireAuthOn(hub, store, req);
    }
    const user = userFromRequest(store, req);
    json(res, 200, { recorders: hub.listRecordersFor(user) });
    return;
  }

  if (req.method === "POST" && path === "/api/recorders") {
    requireHubAdmin(hub, store, req);
    const body = await readJson(req);
    const user = userFromRequest(store, req);
    const rec = recorderFromBody(body, hub, true);
    if (user) rec.ownerId = user.id;
    hub.upsertRecorder(rec);
    json(res, 201, recorderCreatedPayload(hub, req, rec.id));
    return;
  }

  const bridgeCfg = /^\/api\/recorders\/([^/]+)\/bridge-config$/.exec(path);
  if (bridgeCfg) {
    requireHubAdmin(hub, store, req);
    if (req.method !== "GET") {
      res.writeHead(405).end("method not allowed\n");
      return;
    }
    const id = decodeURIComponent(bridgeCfg[1]);
    const full = hub.config.recorders.find((r) => r.id === id);
    if (!full || full.mode !== "bridge" || !full.bridgeToken) {
      json(res, 404, { error: "bridge recorder not found" });
      return;
    }
    json(res, 200, { bridge: bridgePayload(req, full).bridge });
    return;
  }

  const m = /^\/api\/recorders\/([^/]+)$/.exec(path);
  if (!m) {
    res.writeHead(404).end("not found\n");
    return;
  }
  const id = decodeURIComponent(m[1]);

  if (req.method === "PUT") {
    requireHubAdmin(hub, store, req);
    const body = await readJson(req);
    // Id is assigned by the hub on create; clients cannot rename via PUT.
    const rec = recorderFromBody(body, hub, false, id);
    hub.upsertRecorder({ ...rec, id });
    json(res, 200, recorderCreatedPayload(hub, req, id));
    return;
  }

  if (req.method === "DELETE") {
    requireHubAdmin(hub, store, req);
    if (!hub.removeRecorder(id)) {
      json(res, 404, { error: "recorder not found" });
      return;
    }
    json(res, 200, { ok: true });
    return;
  }

  res.writeHead(405).end("method not allowed\n");
}

/**
 * Build a recorder from an Admin POST/PUT body.
 * New instances always get a hub-assigned id (slug of the name, uniquified).
 * Clients cannot pick or change ids — avoids collisions between users.
 */
function recorderFromBody(
  body: Record<string, unknown>,
  hub: Hub,
  isNew: boolean,
  existingId?: string,
): RecorderConfig {
  const label = String(body.label ?? body.name ?? "").trim();
  if (!label) throw new Error("name is required");
  let id: string;
  if (isNew) {
    id = allocateRecorderId(hub, label);
  } else {
    id = existingId || String(body.id ?? "").trim();
    if (!id) throw new Error("recorder id required");
    if (!hub.config.recorders.some((r) => r.id === id)) {
      throw new Error("recorder not found");
    }
  }
  const mode = body.mode === "bridge" ? "bridge" : "pull";
  const existing = hub.config.recorders.find((r) => r.id === id);
  const tokenRaw = body.token;
  const keepToken = body.keepToken === true;
  let token: string | undefined;
  if (typeof tokenRaw === "string" && tokenRaw.trim()) token = tokenRaw.trim();
  else if (keepToken && existing?.token) token = existing.token;
  else if (!isNew && tokenRaw === undefined && existing?.token) token = existing.token;

  if (mode === "bridge") {
    const rotate = body.rotateBridgeToken === true;
    let bridgeToken = existing?.bridgeToken;
    if (isNew || rotate || !bridgeToken) bridgeToken = newBridgeToken();
    return {
      id,
      mode: "bridge",
      url: bridgePlaceholderUrl(id),
      bridgeToken,
      label,
      ...(existing?.ownerId ? { ownerId: existing.ownerId } : {}),
    };
  }

  const address = String(body.address ?? body.url ?? "").trim();
  if (!address) throw new Error("enter the recorder's address (e.g. http://192.168.1.10:8080)");
  const url = recorderWsUrl(address);

  return {
    id,
    mode: "pull",
    url,
    label,
    ...(token ? { token } : {}),
    ...(existing?.ownerId ? { ownerId: existing.ownerId } : {}),
  };
}

/** Unique hub id from the display name (`Home` → `home`, then `home-2`, …). */
function allocateRecorderId(hub: Hub, label: string): string {
  const base = slugId(label || "recorder");
  let id = base;
  let n = 2;
  while (hub.config.recorders.some((r) => r.id === id)) {
    id = `${base}-${n++}`;
  }
  return id;
}

function bridgePayload(req: IncomingMessage, full: RecorderConfig) {
  const host = req.headers.host ?? "localhost";
  const fwd = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim();
  const proto = fwd || "http";
  const wsProto = proto === "https" ? "wss" : "ws";
  const hubUrl = `${proto}://${host}`;
  const bridgeUrl = `${wsProto}://${host}/bridge`;
  return {
    bridge: {
      token: full.bridgeToken,
      bridgeUrl,
      config: {
        hubUrl,
        bridgeUrl,
        token: full.bridgeToken!,
        recorderId: full.id,
        trpUrl: "http://127.0.0.1:8080",
        trpToken: "",
      },
    },
  };
}

function recorderCreatedPayload(hub: Hub, req: IncomingMessage, id: string) {
  const publicRec = hub.listRecorders().find((r) => r.id === id);
  const full = hub.config.recorders.find((r) => r.id === id);
  const out: Record<string, unknown> = { recorder: publicRec };
  if (full?.mode === "bridge" && full.bridgeToken) {
    Object.assign(out, bridgePayload(req, full));
  }
  return out;
}

function serveStatic(res: ServerResponse, path: string): void {
  let rel =
    path === "/"
      ? "/index.html"
      : path === "/admin"
        ? "/admin.html"
        : path === "/docs" || path === "/docs/"
          ? "/docs.html"
          : path;
  // Browsers still probe /favicon.ico by default.
  if (rel === "/favicon.ico") rel = "/favicon.png";
  rel = normalize(rel).replace(/^(\.\.(\/|\\|$))+/, "");
  const file = join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC) || !existsSync(file)) {
    res.writeHead(404, { "content-type": "text/plain" }).end("not found\n");
    return;
  }
  const data = readFileSync(file);
  const ext = extname(file);
  // HTML/JS/CSS must not sit behind a long CDN/browser cache — Admin mode (pull/bridge)
  // regressions look like "Bridge won't save" when an old admin.js is sticky.
  const noStore = ext === ".html" || ext === ".js" || ext === ".css" || ext === ".map" || ext === ".md";
  res.writeHead(200, {
    "content-type": MIME[ext] ?? "application/octet-stream",
    ...(noStore
      ? { "cache-control": "no-store", "cdn-cache-control": "no-store" }
      : { "cache-control": "public, max-age=86400" }),
  }).end(data);
}

function attachClient(hub: Hub, store: HubStore, ws: WebSocket, req: IncomingMessage): void {
  const id = randomUUID();
  const user = userFromRequest(store, req);
  const session = {
    id,
    principal: principalFromUser(user),
    filters: [] as import("./listenHub.js").HubFilter[],
    interest: [] as import("./listenHub.js").HubFilter[],
    sendJson(msg: unknown) {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    },
    sendBinary(buf: Buffer) {
      if (ws.readyState === ws.OPEN) ws.send(buf);
    },
  };
  hub.addClient(session);

  ws.on("message", (data, isBinary) => {
    if (isBinary) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data.toString()) as Record<string, unknown>;
    } catch {
      return;
    }
    hub.handleClientMessage(id, msg);
  });

  ws.on("close", () => hub.removeClient(id));
  ws.on("error", () => hub.removeClient(id));
}

async function proxyCallFile(
  hub: Hub,
  recorderId: string,
  relPath: string,
  ext: string,
  res: ServerResponse,
): Promise<void> {
  const up = hub.upstreams.get(recorderId);
  if (!up) {
    res.writeHead(404).end("recorder not found\n");
    return;
  }

  const viaBridge = await up.fetchCallFile(relPath, ext);
  if (viaBridge) {
    if (viaBridge.error && viaBridge.status >= 400) {
      res.writeHead(viaBridge.status).end(`${viaBridge.error}\n`);
      return;
    }
    const type =
      viaBridge.contentType ??
      (ext === "json" ? "application/json" : ext === "m4a" ? "audio/mp4" : "audio/wav");
    res.writeHead(viaBridge.status, { "content-type": type, "cache-control": "private, max-age=60" }).end(viaBridge.body);
    return;
  }

  const encoded = relPath.split("/").map(encodeURIComponent).join("/");
  const url = new URL(`${up.httpBase()}/calls/${encoded}.${ext}`);
  const token = up.token();
  if (token) url.searchParams.set("token", token);
  try {
    const r = await fetch(url);
    if (!r.ok) {
      res.writeHead(r.status).end(`upstream ${r.status}\n`);
      return;
    }
    const type = r.headers.get("content-type") ?? (ext === "json" ? "application/json" : ext === "m4a" ? "audio/mp4" : "audio/wav");
    const buf = Buffer.from(await r.arrayBuffer());
    res.writeHead(200, { "content-type": type, "cache-control": "private, max-age=60" }).end(buf);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    res.writeHead(502).end(`proxy failed: ${msg}\n`);
  }
}

function attachBridge(hub: Hub, ws: WebSocket): void {
  const timer = setTimeout(() => {
    try {
      ws.close(4001, "bridge hello timeout");
    } catch {
      /* ignore */
    }
  }, 15000);

  const onMsg = (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
    if (isBinary) return;
    const msg = parseBridgeJson(data.toString());
    if (!msg || msg.type !== "bridgeHello") {
      ws.send(JSON.stringify({ type: "bridgeReject", error: "expected bridgeHello" }));
      ws.close(4002, "expected bridgeHello");
      return;
    }
    clearTimeout(timer);
    ws.off("message", onMsg);
    const api = Number(msg.api);
    if (api !== BRIDGE_API) {
      ws.send(JSON.stringify({ type: "bridgeReject", error: `unsupported bridge api ${api}` }));
      ws.close(4003, "bad api");
      return;
    }
    const recorderId = String(msg.recorderId ?? "");
    const token = String(msg.token ?? "");
    const err = hub.acceptBridge(recorderId, token, ws);
    if (err) {
      ws.send(JSON.stringify({ type: "bridgeReject", error: err }));
      ws.close(4004, err);
    }
  };

  ws.on("message", onMsg);
  ws.on("close", () => clearTimeout(timer));
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body, null, 2));
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8") || "{}";
        const v = JSON.parse(raw) as unknown;
        if (!v || typeof v !== "object") reject(new Error("JSON object required"));
        else resolve(v as Record<string, unknown>);
      } catch (e) {
        reject(e instanceof Error ? e : new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}


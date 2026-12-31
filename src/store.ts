/**
 * Durable hub state: users, share grants, private presets, session secret.
 * JSON file with atomic replace (SQLite-shaped tables; swap later if needed).
 */

import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { defaultPublicGrant, type ShareGrant } from "./acl.js";

export interface HubUser {
  id: string;
  /** OIDC subject (issuer|sub). */
  sub: string;
  email: string;
  name: string;
  hubAdmin: boolean;
  createdAt: number;
}

export interface UserPreset {
  userId: string;
  name: string;
  layout: unknown;
  saved: number;
}

interface StoreData {
  version: 1;
  sessionSecret: string;
  users: HubUser[];
  grants: ShareGrant[];
  presets: UserPreset[];
  /** Opaque session id → user id + expiry. */
  sessions: { id: string; userId: string; expiresAt: number }[];
}

function empty(secret?: string): StoreData {
  return {
    version: 1,
    sessionSecret: secret || randomBytes(32).toString("hex"),
    users: [],
    grants: [],
    presets: [],
    sessions: [],
  };
}

export class HubStore {
  private data: StoreData;
  private path: string;

  constructor(path = process.env.HUB_STORE ?? "data/hub-store.json") {
    this.path = resolve(path);
    if (existsSync(this.path)) {
      const raw = JSON.parse(readFileSync(this.path, "utf8")) as StoreData;
      this.data = {
        version: 1,
        sessionSecret: typeof raw.sessionSecret === "string" && raw.sessionSecret ? raw.sessionSecret : randomBytes(32).toString("hex"),
        users: Array.isArray(raw.users) ? raw.users : [],
        grants: Array.isArray(raw.grants) ? raw.grants : [],
        presets: Array.isArray(raw.presets) ? raw.presets : [],
        sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      };
    } else {
      this.data = empty();
      this.persist();
    }
  }

  get sessionSecret(): string {
    return this.data.sessionSecret;
  }

  // ── users ────────────────────────────────────────────────────────────────

  listUsers(): HubUser[] {
    return [...this.data.users].sort((a, b) => a.email.localeCompare(b.email));
  }

  userById(id: string): HubUser | undefined {
    return this.data.users.find((u) => u.id === id);
  }

  userBySub(sub: string): HubUser | undefined {
    return this.data.users.find((u) => u.sub === sub);
  }

  userByEmail(email: string): HubUser | undefined {
    const e = email.trim().toLowerCase();
    return this.data.users.find((u) => u.email.toLowerCase() === e);
  }

  /** Upsert from OIDC claims; promote to hubAdmin when email is in admins. */
  upsertOidcUser(opts: { sub: string; email: string; name?: string; adminEmails: string[] }): HubUser {
    const email = opts.email.trim().toLowerCase();
    const existing = this.userBySub(opts.sub) ?? this.userByEmail(email);
    const wantAdmin = opts.adminEmails.some((a) => a.trim().toLowerCase() === email);
    if (existing) {
      existing.sub = opts.sub;
      existing.email = email;
      if (opts.name) existing.name = opts.name;
      if (wantAdmin) existing.hubAdmin = true;
      this.persist();
      return existing;
    }
    const user: HubUser = {
      id: randomUUID(),
      sub: opts.sub,
      email,
      name: opts.name?.trim() || email,
      hubAdmin: wantAdmin,
      createdAt: Date.now(),
    };
    this.data.users.push(user);
    this.persist();
    return user;
  }

  // ── sessions ─────────────────────────────────────────────────────────────

  createSession(userId: string, ttlMs = 30 * 24 * 60 * 60 * 1000): string {
    this.gcSessions();
    const id = randomBytes(24).toString("base64url");
    this.data.sessions.push({ id, userId, expiresAt: Date.now() + ttlMs });
    this.persist();
    return id;
  }

  sessionUser(sessionId: string | undefined): HubUser | undefined {
    if (!sessionId) return undefined;
    this.gcSessions();
    const s = this.data.sessions.find((x) => x.id === sessionId && x.expiresAt > Date.now());
    return s ? this.userById(s.userId) : undefined;
  }

  destroySession(sessionId: string): void {
    this.data.sessions = this.data.sessions.filter((s) => s.id !== sessionId);
    this.persist();
  }

  private gcSessions(): void {
    const now = Date.now();
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.expiresAt > now);
    if (this.data.sessions.length !== before) this.persist();
  }

  // ── grants ───────────────────────────────────────────────────────────────

  grantsFor(recorderId?: string): ShareGrant[] {
    return recorderId ? this.data.grants.filter((g) => g.recorderId === recorderId) : [...this.data.grants];
  }

  allGrants(): ShareGrant[] {
    return [...this.data.grants];
  }

  /** Ensure a new recorder has the default public full grant. */
  ensureDefaultGrant(recorderId: string): void {
    if (this.data.grants.some((g) => g.recorderId === recorderId)) return;
    this.data.grants.push(defaultPublicGrant(recorderId));
    this.persist();
  }

  setGrants(recorderId: string, grants: ShareGrant[]): void {
    this.data.grants = this.data.grants.filter((g) => g.recorderId !== recorderId);
    for (const g of grants) {
      this.data.grants.push({
        ...g,
        id: g.id || randomUUID(),
        recorderId,
        systems: [...g.systems],
        talkgroups: g.talkgroups.map((t) => ({ system: t.system, talkgroup: t.talkgroup })),
        userIds: [...g.userIds],
      });
    }
    if (!this.data.grants.some((g) => g.recorderId === recorderId)) {
      this.data.grants.push(defaultPublicGrant(recorderId));
    }
    this.persist();
  }

  removeGrants(recorderId: string): void {
    this.data.grants = this.data.grants.filter((g) => g.recorderId !== recorderId);
    this.persist();
  }

  // ── presets (private per user) ───────────────────────────────────────────

  listPresets(userId: string): UserPreset[] {
    return this.data.presets.filter((p) => p.userId === userId).sort((a, b) => b.saved - a.saved);
  }

  savePreset(userId: string, name: string, layout: unknown): UserPreset {
    const n = name.trim();
    if (!n) throw new Error("preset name required");
    const rest = this.data.presets.filter((p) => !(p.userId === userId && p.name === n));
    const row: UserPreset = { userId, name: n, layout, saved: Date.now() };
    rest.push(row);
    const mine = rest.filter((p) => p.userId === userId);
    if (mine.length > 50) {
      mine.sort((a, b) => b.saved - a.saved);
      const keep = new Set(mine.slice(0, 50).map((p) => p.name));
      this.data.presets = rest.filter((p) => p.userId !== userId || keep.has(p.name));
    } else {
      this.data.presets = rest;
    }
    this.persist();
    return row;
  }

  deletePreset(userId: string, name: string): boolean {
    const before = this.data.presets.length;
    this.data.presets = this.data.presets.filter((p) => !(p.userId === userId && p.name === name));
    if (this.data.presets.length === before) return false;
    this.persist();
    return true;
  }

  private persist(): void {
    const dir = dirname(this.path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, "utf8");
    renameSync(tmp, this.path);
  }
}

/**
 * Durable hub state in SQLite: recorders, users, share grants, presets, sessions.
 * Migrates once from legacy `data/hub-store.json` and `config.json` recorders.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import Database from "better-sqlite3";
import { defaultPublicGrant, normalizeEmail, type ShareGrant, type TgRef } from "./acl.js";
import { parseRecorder, type RecorderConfig } from "./config.js";
import { resolveHubStorePath } from "./paths.js";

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

export interface ShareInvite {
  token: string;
  recorderId: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  claimedAt: number | null;
  claimedBy: string | null;
  /** Email that claimed the invite (set on burn). */
  claimedEmail: string | null;
  revokedAt: number | null;
  /** Memorable note (“Dan Discord”) — copied onto the email grant when claimed. */
  label: string;
  systems: string[];
  talkgroups: TgRef[];
}

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface InviteRow {
  token: string;
  recorderId: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  claimedAt: number | null;
  claimedBy: string | null;
  claimedEmail: string | null;
  revokedAt: number | null;
  label: string | null;
  systems: string;
  talkgroups: string;
}

interface LegacyStoreData {
  version?: number;
  sessionSecret?: string;
  users?: HubUser[];
  grants?: ShareGrant[];
  presets?: UserPreset[];
  sessions?: { id: string; userId: string; expiresAt: number }[];
}

export class HubStore {
  private db: Database.Database;
  private path: string;
  private legacyJsonPath: string;

  constructor(path = process.env.HUB_STORE ?? "data/hub.sqlite") {
    // Absolute under hub root unless HUB_STORE is already absolute.
    this.path = resolveHubStorePath(path);
    const dir = dirname(this.path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

    // Legacy JSON path: same dir, old filename (or HUB_STORE_JSON override).
    this.legacyJsonPath = process.env.HUB_STORE_JSON
      ? resolve(process.env.HUB_STORE_JSON)
      : resolve(dir, "hub-store.json");

    this.db = new Database(this.path);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.migrateSchema();
    this.migrateFromLegacyJson();
  }

  close(): void {
    this.db.close();
  }

  get sessionSecret(): string {
    const row = this.db.prepare(`SELECT value FROM meta WHERE key = 'sessionSecret'`).get() as
      | { value: string }
      | undefined;
    if (row?.value) return row.value;
    const secret = randomBytes(32).toString("hex");
    this.db.prepare(`INSERT INTO meta (key, value) VALUES ('sessionSecret', ?)`).run(secret);
    return secret;
  }

  // ── recorders ────────────────────────────────────────────────────────────

  listRecorders(): RecorderConfig[] {
    const rows = this.db
      .prepare(
        `SELECT id, label, mode, url, token, bridge_token AS bridgeToken, owner_id AS ownerId
         FROM recorders ORDER BY id`,
      )
      .all() as Array<{
      id: string;
      label: string | null;
      mode: string;
      url: string;
      token: string | null;
      bridgeToken: string | null;
      ownerId: string | null;
    }>;
    const seen = new Set<string>();
    return rows.map((r, i) =>
      parseRecorder(
        {
          id: r.id,
          ...(r.label ? { label: r.label } : {}),
          mode: r.mode === "bridge" ? "bridge" : "pull",
          url: r.url,
          ...(r.token ? { token: r.token } : {}),
          ...(r.bridgeToken ? { bridgeToken: r.bridgeToken } : {}),
          ...(r.ownerId ? { ownerId: r.ownerId } : {}),
        },
        i,
        seen,
      ),
    );
  }

  recorderById(id: string): RecorderConfig | undefined {
    return this.listRecorders().find((r) => r.id === id);
  }

  upsertRecorder(rec: RecorderConfig): void {
    const mode = rec.mode === "bridge" ? "bridge" : "pull";
    this.db
      .prepare(
        `INSERT INTO recorders (id, label, mode, url, token, bridge_token, owner_id)
         VALUES (@id, @label, @mode, @url, @token, @bridgeToken, @ownerId)
         ON CONFLICT(id) DO UPDATE SET
           label = excluded.label,
           mode = excluded.mode,
           url = excluded.url,
           token = excluded.token,
           bridge_token = excluded.bridge_token,
           owner_id = COALESCE(excluded.owner_id, recorders.owner_id)`,
      )
      .run({
        id: rec.id,
        label: rec.label ?? null,
        mode,
        url: rec.url,
        token: rec.token ?? null,
        bridgeToken: rec.bridgeToken ?? null,
        ownerId: rec.ownerId ?? null,
      });
  }

  removeRecorder(id: string): boolean {
    const info = this.db.prepare(`DELETE FROM recorders WHERE id = ?`).run(id);
    return info.changes > 0;
  }

  /**
   * One-shot import of recorders from config.json when the DB table is empty.
   * Returns how many were imported.
   */
  importRecordersIfEmpty(recorders: RecorderConfig[]): number {
    const count = (
      this.db.prepare(`SELECT COUNT(*) AS n FROM recorders`).get() as { n: number }
    ).n;
    if (count > 0 || !recorders.length) return 0;
    const tx = this.db.transaction((list: RecorderConfig[]) => {
      for (const r of list) {
        this.upsertRecorder(r);
        this.ensureDefaultGrant(r.id);
      }
    });
    tx(recorders);
    return recorders.length;
  }

  // ── users ────────────────────────────────────────────────────────────────

  listUsers(): HubUser[] {
    const rows = this.db
      .prepare(
        `SELECT id, sub, email, name, hub_admin AS hubAdmin, created_at AS createdAt
         FROM users ORDER BY email`,
      )
      .all() as Array<{
      id: string;
      sub: string;
      email: string;
      name: string;
      hubAdmin: number;
      createdAt: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      sub: r.sub,
      email: r.email,
      name: r.name,
      hubAdmin: !!r.hubAdmin,
      createdAt: r.createdAt,
    }));
  }

  userById(id: string): HubUser | undefined {
    return this.listUsers().find((u) => u.id === id);
  }

  userBySub(sub: string): HubUser | undefined {
    const row = this.db
      .prepare(
        `SELECT id, sub, email, name, hub_admin AS hubAdmin, created_at AS createdAt
         FROM users WHERE sub = ?`,
      )
      .get(sub) as
      | { id: string; sub: string; email: string; name: string; hubAdmin: number; createdAt: number }
      | undefined;
    return row
      ? {
          id: row.id,
          sub: row.sub,
          email: row.email,
          name: row.name,
          hubAdmin: !!row.hubAdmin,
          createdAt: row.createdAt,
        }
      : undefined;
  }

  userByEmail(email: string): HubUser | undefined {
    const e = email.trim().toLowerCase();
    const row = this.db
      .prepare(
        `SELECT id, sub, email, name, hub_admin AS hubAdmin, created_at AS createdAt
         FROM users WHERE lower(email) = ?`,
      )
      .get(e) as
      | { id: string; sub: string; email: string; name: string; hubAdmin: number; createdAt: number }
      | undefined;
    return row
      ? {
          id: row.id,
          sub: row.sub,
          email: row.email,
          name: row.name,
          hubAdmin: !!row.hubAdmin,
          createdAt: row.createdAt,
        }
      : undefined;
  }

  /** Upsert from OIDC claims; promote to hubAdmin when email is in admins. */
  upsertOidcUser(opts: { sub: string; email: string; name?: string; adminEmails: string[] }): HubUser {
    const email = opts.email.trim().toLowerCase();
    const existing = this.userBySub(opts.sub) ?? this.userByEmail(email);
    const wantAdmin = opts.adminEmails.some((a) => a.trim().toLowerCase() === email);
    if (existing) {
      const hubAdmin = existing.hubAdmin || wantAdmin;
      const name = opts.name?.trim() || existing.name;
      this.db
        .prepare(
          `UPDATE users SET sub = ?, email = ?, name = ?, hub_admin = ? WHERE id = ?`,
        )
        .run(opts.sub, email, name, hubAdmin ? 1 : 0, existing.id);
      return { ...existing, sub: opts.sub, email, name, hubAdmin };
    }
    const user: HubUser = {
      id: randomUUID(),
      sub: opts.sub,
      email,
      name: opts.name?.trim() || email,
      hubAdmin: wantAdmin,
      createdAt: Date.now(),
    };
    this.db
      .prepare(
        `INSERT INTO users (id, sub, email, name, hub_admin, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(user.id, user.sub, user.email, user.name, user.hubAdmin ? 1 : 0, user.createdAt);
    return user;
  }

  // ── sessions ─────────────────────────────────────────────────────────────

  createSession(userId: string, ttlMs = 30 * 24 * 60 * 60 * 1000): string {
    this.gcSessions();
    const id = randomBytes(24).toString("base64url");
    this.db
      .prepare(`INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`)
      .run(id, userId, Date.now() + ttlMs);
    return id;
  }

  sessionUser(sessionId: string | undefined): HubUser | undefined {
    if (!sessionId) return undefined;
    this.gcSessions();
    const row = this.db
      .prepare(`SELECT user_id AS userId FROM sessions WHERE id = ? AND expires_at > ?`)
      .get(sessionId, Date.now()) as { userId: string } | undefined;
    return row ? this.userById(row.userId) : undefined;
  }

  destroySession(sessionId: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionId);
  }

  private gcSessions(): void {
    this.db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`).run(Date.now());
  }

  // ── grants ───────────────────────────────────────────────────────────────

  grantsFor(recorderId?: string): ShareGrant[] {
    return recorderId
      ? this.allGrants().filter((g) => g.recorderId === recorderId)
      : this.allGrants();
  }

  allGrants(): ShareGrant[] {
    const rows = this.db
      .prepare(
        `SELECT id, recorder_id AS recorderId, audience, systems_json AS systems,
                talkgroups_json AS talkgroups, user_ids_json AS userIds,
                emails_json AS emails, label
         FROM grants ORDER BY recorder_id, id`,
      )
      .all() as Array<{
      id: string;
      recorderId: string;
      audience: string;
      systems: string;
      talkgroups: string;
      userIds: string;
      emails: string | null;
      label: string | null;
    }>;
    return rows.map((r) => ({
      id: r.id,
      recorderId: r.recorderId,
      audience: r.audience as ShareGrant["audience"],
      systems: JSON.parse(r.systems) as string[],
      talkgroups: JSON.parse(r.talkgroups) as ShareGrant["talkgroups"],
      emails: r.emails ? (JSON.parse(r.emails) as string[]) : [],
      userIds: JSON.parse(r.userIds) as string[],
      label: r.label ?? "",
    }));
  }

  /** Ensure a new recorder has the default public full grant. */
  ensureDefaultGrant(recorderId: string): void {
    const n = (
      this.db.prepare(`SELECT COUNT(*) AS n FROM grants WHERE recorder_id = ?`).get(recorderId) as {
        n: number;
      }
    ).n;
    if (n > 0) return;
    this.insertGrant(defaultPublicGrant(recorderId));
  }

  setGrants(recorderId: string, grants: ShareGrant[]): void {
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM grants WHERE recorder_id = ?`).run(recorderId);
      for (const g of grants) {
        this.insertGrant({
          ...g,
          id: g.id || randomUUID(),
          recorderId,
          systems: [...g.systems],
          talkgroups: g.talkgroups.map((t) => ({ system: t.system, talkgroup: t.talkgroup })),
          emails: [...(g.emails ?? [])],
          userIds: [...(g.userIds ?? [])],
          label: g.label?.trim() || "",
        });
      }
      const n = (
        this.db.prepare(`SELECT COUNT(*) AS n FROM grants WHERE recorder_id = ?`).get(recorderId) as {
          n: number;
        }
      ).n;
      if (n === 0) this.insertGrant(defaultPublicGrant(recorderId));
    });
    tx();
  }

  removeGrants(recorderId: string): void {
    this.db.prepare(`DELETE FROM grants WHERE recorder_id = ?`).run(recorderId);
  }

  private insertGrant(g: ShareGrant): void {
    this.db
      .prepare(
        `INSERT INTO grants (id, recorder_id, audience, systems_json, talkgroups_json, user_ids_json, emails_json, label)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        g.id,
        g.recorderId,
        g.audience,
        JSON.stringify(g.systems),
        JSON.stringify(g.talkgroups),
        JSON.stringify(g.userIds ?? []),
        JSON.stringify(g.emails ?? []),
        g.label?.trim() || "",
      );
  }

  // ── presets (private per user) ───────────────────────────────────────────

  listPresets(userId: string): UserPreset[] {
    const rows = this.db
      .prepare(
        `SELECT user_id AS userId, name, layout_json AS layout, saved
         FROM presets WHERE user_id = ? ORDER BY saved DESC`,
      )
      .all(userId) as Array<{ userId: string; name: string; layout: string; saved: number }>;
    return rows.map((r) => ({
      userId: r.userId,
      name: r.name,
      layout: JSON.parse(r.layout) as unknown,
      saved: r.saved,
    }));
  }

  savePreset(userId: string, name: string, layout: unknown): UserPreset {
    const n = name.trim();
    if (!n) throw new Error("preset name required");
    const row: UserPreset = { userId, name: n, layout, saved: Date.now() };
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO presets (user_id, name, layout_json, saved)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(user_id, name) DO UPDATE SET layout_json = excluded.layout_json, saved = excluded.saved`,
        )
        .run(userId, n, JSON.stringify(layout), row.saved);
      const mine = this.db
        .prepare(`SELECT name, saved FROM presets WHERE user_id = ? ORDER BY saved DESC`)
        .all(userId) as Array<{ name: string; saved: number }>;
      if (mine.length > 50) {
        const drop = mine.slice(50).map((p) => p.name);
        const del = this.db.prepare(`DELETE FROM presets WHERE user_id = ? AND name = ?`);
        for (const name of drop) del.run(userId, name);
      }
    });
    tx();
    return row;
  }

  deletePreset(userId: string, name: string): boolean {
    const info = this.db
      .prepare(`DELETE FROM presets WHERE user_id = ? AND name = ?`)
      .run(userId, name);
    return info.changes > 0;
  }

  // ── single-use invites ───────────────────────────────────────────────────

  createInvite(opts: {
    recorderId: string;
    createdBy: string;
    label?: string;
    systems?: string[];
    talkgroups?: TgRef[];
    ttlMs?: number;
  }): ShareInvite {
    const token = randomBytes(24).toString("base64url");
    const createdAt = Date.now();
    const expiresAt = createdAt + (opts.ttlMs ?? INVITE_TTL_MS);
    const label = (opts.label ?? "").trim();
    const systems = [...(opts.systems ?? [])];
    const talkgroups = (opts.talkgroups ?? []).map((t) => ({
      system: t.system,
      talkgroup: t.talkgroup,
    }));
    this.db
      .prepare(
        `INSERT INTO invites (
           token, recorder_id, created_by, created_at, expires_at,
           claimed_at, claimed_by, claimed_email, revoked_at, label, systems_json, talkgroups_json
         ) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?)`,
      )
      .run(
        token,
        opts.recorderId,
        opts.createdBy,
        createdAt,
        expiresAt,
        label,
        JSON.stringify(systems),
        JSON.stringify(talkgroups),
      );
    return {
      token,
      recorderId: opts.recorderId,
      createdBy: opts.createdBy,
      createdAt,
      expiresAt,
      claimedAt: null,
      claimedBy: null,
      claimedEmail: null,
      revokedAt: null,
      label,
      systems,
      talkgroups,
    };
  }

  getInvite(token: string): ShareInvite | undefined {
    const row = this.db
      .prepare(
        `SELECT token, recorder_id AS recorderId, created_by AS createdBy,
                created_at AS createdAt, expires_at AS expiresAt,
                claimed_at AS claimedAt, claimed_by AS claimedBy, claimed_email AS claimedEmail,
                revoked_at AS revokedAt, label,
                systems_json AS systems, talkgroups_json AS talkgroups
         FROM invites WHERE token = ?`,
      )
      .get(token) as InviteRow | undefined;
    return row ? this.mapInvite(row) : undefined;
  }

  listInvites(recorderId: string): ShareInvite[] {
    const rows = this.db
      .prepare(
        `SELECT token, recorder_id AS recorderId, created_by AS createdBy,
                created_at AS createdAt, expires_at AS expiresAt,
                claimed_at AS claimedAt, claimed_by AS claimedBy, claimed_email AS claimedEmail,
                revoked_at AS revokedAt, label,
                systems_json AS systems, talkgroups_json AS talkgroups
         FROM invites WHERE recorder_id = ?
         ORDER BY created_at DESC`,
      )
      .all(recorderId) as InviteRow[];
    return rows.map((r) => this.mapInvite(r));
  }

  /**
   * Burn a single-use invite and attach a one-email users grant (label preserved).
   * Throws with a short message on invalid / expired / already claimed / revoked.
   */
  claimInvite(token: string, user: HubUser): ShareInvite {
    const email = normalizeEmail(user.email);
    if (!email) throw new Error("invite requires a signed-in user with an email");

    const claim = this.db.transaction(() => {
      const inv = this.getInvite(token);
      if (!inv) throw new Error("invite not found");
      if (inv.revokedAt) throw new Error("invite revoked");
      if (inv.claimedAt) throw new Error("invite already used");
      if (inv.expiresAt <= Date.now()) throw new Error("invite expired");

      this.upsertPersonGrant(inv.recorderId, email, inv.label, inv.systems, inv.talkgroups);
      const claimedAt = Date.now();
      const info = this.db
        .prepare(
          `UPDATE invites SET claimed_at = ?, claimed_by = ?, claimed_email = ?
           WHERE token = ? AND claimed_at IS NULL AND revoked_at IS NULL AND expires_at > ?`,
        )
        .run(claimedAt, user.id, email, token, claimedAt);
      if (info.changes !== 1) throw new Error("invite already used");
      const after = this.getInvite(token);
      if (!after?.claimedAt) throw new Error("invite already used");
      return after;
    });
    return claim();
  }

  /** Owner (or hub admin) may revoke a pending invite. */
  revokeInvite(token: string, actor: { id: string; hubAdmin: boolean }, recorderOwnerId?: string | null): boolean {
    const inv = this.getInvite(token);
    if (!inv) return false;
    if (inv.claimedAt || inv.revokedAt) return false;
    const allowed =
      actor.hubAdmin || inv.createdBy === actor.id || (recorderOwnerId != null && recorderOwnerId === actor.id);
    if (!allowed) throw new Error("forbidden");
    const info = this.db
      .prepare(`UPDATE invites SET revoked_at = ? WHERE token = ? AND claimed_at IS NULL AND revoked_at IS NULL`)
      .run(Date.now(), token);
    return info.changes > 0;
  }

  private mapInvite(row: InviteRow): ShareInvite {
    return {
      token: row.token,
      recorderId: row.recorderId,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      claimedAt: row.claimedAt,
      claimedBy: row.claimedBy,
      claimedEmail: row.claimedEmail,
      revokedAt: row.revokedAt,
      label: row.label ?? "",
      systems: JSON.parse(row.systems) as string[],
      talkgroups: JSON.parse(row.talkgroups) as TgRef[],
    };
  }

  /**
   * One email ↔ one users grant (same scope). Updates label if the grant already exists.
   */
  private upsertPersonGrant(
    recorderId: string,
    email: string,
    label: string,
    systems: string[],
    talkgroups: TgRef[],
  ): void {
    const e = normalizeEmail(email);
    const scopeKey = (g: ShareGrant) =>
      `${JSON.stringify([...g.systems].sort())}|${JSON.stringify(
        g.talkgroups
          .map((t) => ({ system: t.system, talkgroup: t.talkgroup }))
          .sort((a, b) => a.system.localeCompare(b.system) || a.talkgroup - b.talkgroup),
      )}`;
    const want = scopeKey({
      id: "",
      recorderId,
      audience: "users",
      systems,
      talkgroups,
      emails: [],
      userIds: [],
    });
    const grants = this.grantsFor(recorderId);
    const match = grants.find(
      (g) =>
        g.audience === "users" &&
        g.emails.length === 1 &&
        normalizeEmail(g.emails[0]) === e &&
        scopeKey(g) === want,
    );
    if (match) {
      if (label.trim() && !match.label) match.label = label.trim();
      this.setGrants(recorderId, grants);
      return;
    }
    grants.push({
      id: randomUUID(),
      recorderId,
      audience: "users",
      systems: [...systems],
      talkgroups: talkgroups.map((t) => ({ system: t.system, talkgroup: t.talkgroup })),
      emails: [e],
      userIds: [],
      label: label.trim(),
    });
    this.setGrants(recorderId, grants);
  }

  // ── schema + legacy migration ────────────────────────────────────────────

  private migrateSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS recorders (
        id TEXT PRIMARY KEY,
        label TEXT,
        mode TEXT NOT NULL DEFAULT 'pull',
        url TEXT NOT NULL,
        token TEXT,
        bridge_token TEXT,
        owner_id TEXT
      );
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        sub TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        name TEXT NOT NULL,
        hub_admin INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS users_email ON users(email);
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);
      CREATE TABLE IF NOT EXISTS grants (
        id TEXT PRIMARY KEY,
        recorder_id TEXT NOT NULL,
        audience TEXT NOT NULL,
        systems_json TEXT NOT NULL,
        talkgroups_json TEXT NOT NULL,
        user_ids_json TEXT NOT NULL,
        emails_json TEXT NOT NULL DEFAULT '[]',
        label TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS grants_recorder ON grants(recorder_id);
      CREATE TABLE IF NOT EXISTS presets (
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        layout_json TEXT NOT NULL,
        saved INTEGER NOT NULL,
        PRIMARY KEY (user_id, name)
      );
      CREATE TABLE IF NOT EXISTS invites (
        token TEXT PRIMARY KEY,
        recorder_id TEXT NOT NULL,
        created_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        claimed_at INTEGER,
        claimed_by TEXT,
        claimed_email TEXT,
        revoked_at INTEGER,
        label TEXT NOT NULL DEFAULT '',
        systems_json TEXT NOT NULL DEFAULT '[]',
        talkgroups_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS invites_recorder ON invites(recorder_id);
    `);
    // Existing DBs created before email-based sharing / labels.
    const grantCols = this.db.prepare(`PRAGMA table_info(grants)`).all() as Array<{ name: string }>;
    if (!grantCols.some((c) => c.name === "emails_json")) {
      this.db.exec(`ALTER TABLE grants ADD COLUMN emails_json TEXT NOT NULL DEFAULT '[]'`);
    }
    if (!grantCols.some((c) => c.name === "label")) {
      this.db.exec(`ALTER TABLE grants ADD COLUMN label TEXT NOT NULL DEFAULT ''`);
    }
    const inviteCols = this.db.prepare(`PRAGMA table_info(invites)`).all() as Array<{ name: string }>;
    if (inviteCols.length && !inviteCols.some((c) => c.name === "label")) {
      this.db.exec(`ALTER TABLE invites ADD COLUMN label TEXT NOT NULL DEFAULT ''`);
    }
    if (inviteCols.length && !inviteCols.some((c) => c.name === "claimed_email")) {
      this.db.exec(`ALTER TABLE invites ADD COLUMN claimed_email TEXT`);
    }
  }

  private migrateFromLegacyJson(): void {
    if (!existsSync(this.legacyJsonPath)) return;
    const userCount = (this.db.prepare(`SELECT COUNT(*) AS n FROM users`).get() as { n: number }).n;
    const grantCount = (this.db.prepare(`SELECT COUNT(*) AS n FROM grants`).get() as { n: number }).n;
    if (userCount > 0 || grantCount > 0) {
      // Already have SQLite data — leave the JSON alone (operator can delete).
      return;
    }
    let raw: LegacyStoreData;
    try {
      raw = JSON.parse(readFileSync(this.legacyJsonPath, "utf8")) as LegacyStoreData;
    } catch {
      return;
    }
    const tx = this.db.transaction(() => {
      if (typeof raw.sessionSecret === "string" && raw.sessionSecret) {
        this.db
          .prepare(
            `INSERT INTO meta (key, value) VALUES ('sessionSecret', ?)
             ON CONFLICT(key) DO NOTHING`,
          )
          .run(raw.sessionSecret);
      }
      for (const u of raw.users ?? []) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO users (id, sub, email, name, hub_admin, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(u.id, u.sub, u.email, u.name, u.hubAdmin ? 1 : 0, u.createdAt);
      }
      for (const s of raw.sessions ?? []) {
        this.db
          .prepare(`INSERT OR IGNORE INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)`)
          .run(s.id, s.userId, s.expiresAt);
      }
      for (const g of raw.grants ?? []) {
        this.insertGrant({
          id: g.id,
          recorderId: g.recorderId,
          audience: g.audience,
          systems: [...(g.systems ?? [])],
          talkgroups: (g.talkgroups ?? []).map((t) => ({ system: t.system, talkgroup: t.talkgroup })),
          emails: [...((g as ShareGrant).emails ?? [])],
          userIds: [...(g.userIds ?? [])],
          label: (g as ShareGrant).label ?? "",
        });
      }
      for (const p of raw.presets ?? []) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO presets (user_id, name, layout_json, saved) VALUES (?, ?, ?, ?)`,
          )
          .run(p.userId, p.name, JSON.stringify(p.layout), p.saved);
      }
    });
    tx();
    // Rename legacy file so we don't re-import; keep a backup.
    try {
      const bak = `${this.legacyJsonPath}.migrated`;
      if (existsSync(bak)) unlinkSync(bak);
      renameSync(this.legacyJsonPath, bak);
    } catch {
      /* leave JSON in place if rename fails */
    }
  }
}

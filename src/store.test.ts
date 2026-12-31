import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HubStore } from "./store.js";

const dirs: string[] = [];
const open: HubStore[] = [];

afterEach(() => {
  for (const s of open.splice(0)) {
    try {
      s.close();
    } catch {
      /* already closed */
    }
  }
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* Windows may still hold WAL briefly */
    }
  }
});

function tempStore(opts?: { seedJson?: object }) {
  const dir = mkdtempSync(join(tmpdir(), "hub-store-"));
  dirs.push(dir);
  if (opts?.seedJson) {
    writeFileSync(join(dir, "hub-store.json"), JSON.stringify(opts.seedJson), "utf8");
  }
  const s = new HubStore(join(dir, "hub.sqlite"));
  open.push(s);
  return s;
}

describe("HubStore", () => {
  it("creates default public grant for a recorder", () => {
    const s = tempStore();
    s.ensureDefaultGrant("home");
    const g = s.grantsFor("home");
    expect(g).toHaveLength(1);
    expect(g[0].audience).toBe("public");
    expect(g[0].systems).toEqual([]);
    expect(g[0].talkgroups).toEqual([]);
  });

  it("upserts OIDC users and sessions", () => {
    const s = tempStore();
    const u = s.upsertOidcUser({
      sub: "iss|1",
      email: "A@Example.com",
      name: "A",
      adminEmails: ["a@example.com"],
    });
    expect(u.hubAdmin).toBe(true);
    expect(u.email).toBe("a@example.com");
    const sid = s.createSession(u.id);
    expect(s.sessionUser(sid)?.id).toBe(u.id);
    s.destroySession(sid);
    expect(s.sessionUser(sid)).toBeUndefined();
  });

  it("keeps presets private per user", () => {
    const s = tempStore();
    const a = s.upsertOidcUser({ sub: "a", email: "a@x.com", adminEmails: [] });
    const b = s.upsertOidcUser({ sub: "b", email: "b@x.com", adminEmails: [] });
    s.savePreset(a.id, "Night", { version: 1, cards: [] });
    s.savePreset(b.id, "Night", { version: 1, cards: [{ id: "1" }] });
    expect(s.listPresets(a.id)).toHaveLength(1);
    expect(s.listPresets(b.id)[0].layout).toEqual({ version: 1, cards: [{ id: "1" }] });
  });

  it("persists recorders in SQLite", () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-store-"));
    dirs.push(dir);
    const path = join(dir, "hub.sqlite");
    const s1 = new HubStore(path);
    open.push(s1);
    s1.upsertRecorder({ id: "home", url: "ws://127.0.0.1:8080/api/ws", label: "Home", token: "trp_x" });
    s1.ensureDefaultGrant("home");
    s1.close();
    open.pop();
    const s2 = new HubStore(path);
    open.push(s2);
    const list = s2.listRecorders();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("home");
    expect(list[0].token).toBe("trp_x");
    expect(list[0].label).toBe("Home");
  });

  it("imports recorders once when the table is empty", () => {
    const s = tempStore();
    const n = s.importRecordersIfEmpty([
      { id: "a", url: "ws://127.0.0.1:1/api/ws" },
      { id: "b", url: "ws://127.0.0.1:2/api/ws", mode: "bridge", bridgeToken: "tok" },
    ]);
    expect(n).toBe(2);
    expect(s.importRecordersIfEmpty([{ id: "c", url: "ws://127.0.0.1:3/api/ws" }])).toBe(0);
    expect(s.listRecorders().map((r) => r.id).sort()).toEqual(["a", "b"]);
    expect(s.grantsFor("a")).toHaveLength(1);
  });

  it("migrates legacy hub-store.json", () => {
    const s = tempStore({
      seedJson: {
        version: 1,
        sessionSecret: "legacy-secret",
        users: [
          {
            id: "u1",
            sub: "iss|1",
            email: "a@x.com",
            name: "A",
            hubAdmin: true,
            createdAt: 1,
          },
        ],
        grants: [
          {
            id: "g1",
            recorderId: "home",
            audience: "public",
            systems: [],
            talkgroups: [],
            userIds: [],
          },
        ],
        presets: [],
        sessions: [],
      },
    });
    expect(s.sessionSecret).toBe("legacy-secret");
    expect(s.userByEmail("a@x.com")?.hubAdmin).toBe(true);
    expect(s.grantsFor("home")).toHaveLength(1);
  });

  it("single-use invite claims once then rejects", () => {
    const s = tempStore();
    s.ensureDefaultGrant("home");
    const owner = s.upsertOidcUser({
      sub: "owner",
      email: "owner@x.com",
      adminEmails: [],
    });
    const guest = s.upsertOidcUser({
      sub: "guest",
      email: "guest@x.com",
      adminEmails: [],
    });
    const inv = s.createInvite({
      recorderId: "home",
      createdBy: owner.id,
      label: "Dan Discord",
      systems: ["county"],
    });
    expect(inv.label).toBe("Dan Discord");
    const claimed = s.claimInvite(inv.token, guest);
    expect(claimed.claimedBy).toBe(guest.id);
    expect(claimed.claimedEmail).toBe("guest@x.com");
    const usersGrant = s.grantsFor("home").find((g) => g.audience === "users");
    expect(usersGrant?.emails).toEqual(["guest@x.com"]);
    expect(usersGrant?.label).toBe("Dan Discord");
    expect(usersGrant?.systems).toEqual(["county"]);
    expect(() => s.claimInvite(inv.token, guest)).toThrow(/already used/);
  });

  it("rejects expired and revoked invites", () => {
    const s = tempStore();
    s.ensureDefaultGrant("home");
    const owner = s.upsertOidcUser({ sub: "o", email: "o@x.com", adminEmails: [] });
    const guest = s.upsertOidcUser({ sub: "g", email: "g@x.com", adminEmails: [] });
    const expired = s.createInvite({ recorderId: "home", createdBy: owner.id, ttlMs: -1 });
    expect(() => s.claimInvite(expired.token, guest)).toThrow(/expired/);
    const pending = s.createInvite({ recorderId: "home", createdBy: owner.id });
    expect(s.revokeInvite(pending.token, owner, owner.id)).toBe(true);
    expect(() => s.claimInvite(pending.token, guest)).toThrow(/revoked/);
  });
});

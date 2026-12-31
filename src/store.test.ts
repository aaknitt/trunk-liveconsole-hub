import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HubStore } from "./store.js";

const dirs: string[] = [];

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), "hub-store-"));
  dirs.push(dir);
  return new HubStore(join(dir, "hub-store.json"));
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
});

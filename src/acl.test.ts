import { describe, expect, it } from "vitest";
import {
  allowedTgKeys,
  defaultPublicGrant,
  expandByPatches,
  filterCatalog,
  filterHubFilters,
  grantMatchesAudience,
  tgKey,
  type Principal,
  type ShareGrant,
} from "./acl.js";

const anon: Principal = { userId: null, email: null, hubAdmin: false };
const alice: Principal = { userId: "alice", email: "alice@example.com", hubAdmin: false };
const bob: Principal = { userId: "bob", email: "bob@example.com", hubAdmin: false };

const catalogTgs = [
  { system: "county", talkgroup: 1001 },
  { system: "county", talkgroup: 1002 },
  { system: "city", talkgroup: 2001 },
];

describe("grantMatchesAudience", () => {
  it("public matches everyone", () => {
    const g = defaultPublicGrant("home");
    expect(grantMatchesAudience(g, anon)).toBe(true);
    expect(grantMatchesAudience(g, alice)).toBe(true);
  });

  it("logged_in requires a user", () => {
    const g: ShareGrant = { ...defaultPublicGrant("home"), audience: "logged_in" };
    expect(grantMatchesAudience(g, anon)).toBe(false);
    expect(grantMatchesAudience(g, alice)).toBe(true);
  });

  it("users matches id or email", () => {
    const byId: ShareGrant = {
      ...defaultPublicGrant("home"),
      audience: "users",
      emails: [],
      userIds: ["alice"],
    };
    expect(grantMatchesAudience(byId, anon)).toBe(false);
    expect(grantMatchesAudience(byId, alice)).toBe(true);
    expect(grantMatchesAudience(byId, bob)).toBe(false);

    const byEmail: ShareGrant = {
      ...defaultPublicGrant("home"),
      audience: "users",
      emails: ["Bob@Example.com"],
      userIds: [],
    };
    expect(grantMatchesAudience(byEmail, bob)).toBe(true);
    expect(grantMatchesAudience(byEmail, alice)).toBe(false);
  });
});

describe("allowedTgKeys", () => {
  it("full public grant ⇒ all", () => {
    expect(allowedTgKeys([defaultPublicGrant("home")], anon, "home", catalogTgs)).toBe("all");
  });

  it("empty grants ⇒ nothing", () => {
    expect(allowedTgKeys([], anon, "home", catalogTgs)).toEqual(new Set());
  });

  it("system allowlist", () => {
    const g: ShareGrant = {
      id: "1",
      recorderId: "home",
      audience: "public",
      systems: ["county"],
      talkgroups: [],
      emails: [],
      userIds: [],
    };
    const a = allowedTgKeys([g], anon, "home", catalogTgs);
    expect(a).toEqual(new Set([tgKey("county", 1001), tgKey("county", 1002)]));
  });

  it("talkgroup allowlist + patch expands", () => {
    const g: ShareGrant = {
      id: "1",
      recorderId: "home",
      audience: "public",
      systems: [],
      talkgroups: [{ system: "county", talkgroup: 1001 }],
      emails: [],
      userIds: [],
    };
    const patches = new Map([["county", [[1001, 1002]]]]);
    const a = allowedTgKeys([g], anon, "home", catalogTgs, patches);
    expect(a).toEqual(new Set([tgKey("county", 1001), tgKey("county", 1002)]));
  });

  it("stacks public + named user grants", () => {
    const grants: ShareGrant[] = [
      {
        id: "1",
        recorderId: "home",
        audience: "public",
        systems: [],
        talkgroups: [{ system: "county", talkgroup: 1001 }],
        emails: [],
      userIds: [],
      },
      {
        id: "2",
        recorderId: "home",
        audience: "users",
        systems: ["city"],
        talkgroups: [],
        emails: [],
        userIds: ["alice"],
      },
    ];
    const forAnon = allowedTgKeys(grants, anon, "home", catalogTgs) as Set<string>;
    expect(forAnon.has(tgKey("county", 1001))).toBe(true);
    expect(forAnon.has(tgKey("city", 2001))).toBe(false);

    const forAlice = allowedTgKeys(grants, alice, "home", catalogTgs) as Set<string>;
    expect(forAlice.has(tgKey("county", 1001))).toBe(true);
    expect(forAlice.has(tgKey("city", 2001))).toBe(true);
  });
});

describe("expandByPatches", () => {
  it("is transitive within a group", () => {
    const allowed = new Set([tgKey("s", 1)]);
    expandByPatches(allowed, new Map([["s", [[1, 2, 3]]]]));
    expect(allowed).toEqual(new Set([tgKey("s", 1), tgKey("s", 2), tgKey("s", 3)]));
  });
});

describe("filterCatalog", () => {
  it("keeps only allowed talkgroups and systems", () => {
    const cat = {
      recorders: [{ id: "home" }],
      systems: [
        { recorder: "home", shortName: "county" },
        { recorder: "home", shortName: "city" },
      ],
      talkgroups: [
        { recorder: "home", system: "county", talkgroup: 1001 },
        { recorder: "home", system: "city", talkgroup: 2001 },
      ],
    };
    const grants: ShareGrant[] = [
      {
        id: "1",
        recorderId: "home",
        audience: "public",
        systems: ["county"],
        talkgroups: [],
        emails: [],
      userIds: [],
      },
    ];
    const out = filterCatalog(cat, grants, anon, new Map());
    expect(out.talkgroups.map((t) => t.talkgroup)).toEqual([1001]);
    expect(out.systems.map((s) => s.shortName)).toEqual(["county"]);
    expect(out.recorders.map((r) => r.id)).toEqual(["home"]);
  });
});

describe("filterHubFilters", () => {
  it("drops disallowed filters", () => {
    const grants: ShareGrant[] = [
      {
        id: "1",
        recorderId: "home",
        audience: "public",
        systems: [],
        talkgroups: [{ system: "county", talkgroup: 1001 }],
        emails: [],
      userIds: [],
      },
    ];
    const cat = new Map([["home", catalogTgs]]);
    const out = filterHubFilters(
      [
        { recorder: "home", system: "county", talkgroup: 1001 },
        { recorder: "home", system: "county", talkgroup: 1002 },
      ],
      grants,
      anon,
      cat,
      new Map(),
    );
    expect(out).toEqual([{ recorder: "home", system: "county", talkgroup: 1001 }]);
  });
});

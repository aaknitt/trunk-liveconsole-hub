import { describe, expect, it } from "vitest";
import type { ShareGrant } from "./acl.js";
import {
  emptyScope,
  grantsToScopeByRecorder,
  peopleFromGrants,
  rebuildGrantsForRecorder,
  scopeToTree,
  treeToScope,
  treeToScopeByRecorder,
} from "./sharingTree.js";

describe("treeToScope / scopeToTree", () => {
  it("encodes whole instance", () => {
    expect(treeToScope({ checked: true, whole: true, systems: {} })).toEqual(emptyScope());
    expect(scopeToTree(emptyScope(), ["county"], [{ system: "county", talkgroup: 1 }])).toEqual({
      checked: true,
      whole: true,
      systems: {},
    });
  });

  it("encodes full systems and partial talkgroups", () => {
    const scope = treeToScope({
      checked: true,
      whole: false,
      systems: {
        county: "all",
        city: [2001, 2002],
      },
    });
    expect(scope).toEqual({
      systems: ["county"],
      talkgroups: [
        { system: "city", talkgroup: 2001 },
        { system: "city", talkgroup: 2002 },
      ],
    });
    const tree = scopeToTree(scope!, ["county", "city"], [
      { system: "county", talkgroup: 1001 },
      { system: "city", talkgroup: 2001 },
      { system: "city", talkgroup: 2002 },
      { system: "city", talkgroup: 2003 },
    ]);
    expect(tree.checked).toBe(true);
    expect(tree.whole).toBe(false);
    expect(tree.systems.county).toBe("all");
    expect(tree.systems.city).toEqual([2001, 2002]);
  });

  it("unchecked returns null", () => {
    expect(treeToScope({ checked: false, whole: false, systems: {} })).toBeNull();
  });

  it("checked with empty catalog children ⇒ whole", () => {
    expect(treeToScope({ checked: true, whole: false, systems: {} })).toEqual(emptyScope());
  });
});

describe("rebuildGrantsForRecorder", () => {
  it("builds public + logged_in + people", () => {
    const grants = rebuildGrantsForRecorder(
      "home",
      { systems: [], talkgroups: [] },
      { systems: ["county"], talkgroups: [] },
      [
        {
          email: "dan@x.com",
          label: "Dan Discord",
          scopes: {
            home: { systems: [], talkgroups: [{ system: "city", talkgroup: 9 }] },
          },
        },
      ],
    );
    expect(grants).toHaveLength(3);
    expect(grants[0].audience).toBe("public");
    expect(grants[1].audience).toBe("logged_in");
    expect(grants[1].systems).toEqual(["county"]);
    expect(grants[2].emails).toEqual(["dan@x.com"]);
    expect(grants[2].label).toBe("Dan Discord");
  });

  it("omits audiences with no scope", () => {
    expect(rebuildGrantsForRecorder("home", undefined, undefined, [])).toEqual([]);
  });
});

describe("peopleFromGrants / grantsToScopeByRecorder", () => {
  const grants: ShareGrant[] = [
    {
      id: "1",
      recorderId: "home",
      audience: "public",
      systems: [],
      talkgroups: [],
      emails: [],
      userIds: [],
    },
    {
      id: "2",
      recorderId: "home",
      audience: "users",
      systems: ["county"],
      talkgroups: [],
      emails: ["a@x.com"],
      userIds: [],
      label: "Alice",
    },
    {
      id: "3",
      recorderId: "cabin",
      audience: "users",
      systems: [],
      talkgroups: [],
      emails: ["a@x.com"],
      userIds: [],
      label: "Alice",
    },
  ];

  it("collects people across recorders", () => {
    const people = peopleFromGrants(grants);
    expect(people).toHaveLength(1);
    expect(people[0].email).toBe("a@x.com");
    expect(people[0].scopes.home.systems).toEqual(["county"]);
    expect(people[0].scopes.cabin).toEqual(emptyScope());
  });

  it("maps public scopes", () => {
    expect(grantsToScopeByRecorder(grants, "public")).toEqual({ home: emptyScope() });
  });

  it("round-trips via treeByRecorder", () => {
    const scopes = { home: { systems: ["county"] as string[], talkgroups: [] as { system: string; talkgroup: number }[] } };
    const tree = {
      home: scopeToTree(scopes.home, ["county"], [{ system: "county", talkgroup: 1 }]),
    };
    expect(treeToScopeByRecorder(tree)).toEqual(scopes);
  });
});

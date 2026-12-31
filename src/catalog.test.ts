import { describe, expect, it } from "vitest";
import { fromTrpConfig, mergeCatalog, talkgroupsFromTrp, type RecorderSnapshot } from "./catalog.js";

describe("mergeCatalog", () => {
  it("merges systems and talkgroups from several recorders", () => {
    const a: RecorderSnapshot = {
      id: "home",
      label: "Home",
      connected: true,
      version: "0.8.3",
      capabilities: ["listenFilters"],
      systems: [{ recorder: "home", shortName: "county", kind: "trunked", id: 1 }],
      talkgroups: [{ recorder: "home", system: "county", talkgroup: 1001, alphaTag: "Dispatch" }],
    };
    const b: RecorderSnapshot = {
      id: "cabin",
      connected: false,
      capabilities: [],
      systems: [{ recorder: "cabin", shortName: "county", kind: "trunked", id: 1 }],
      talkgroups: [{ recorder: "cabin", system: "county", talkgroup: 2002 }],
    };
    const cat = mergeCatalog([a, b]);
    expect(cat.recorders).toEqual([
      { id: "home", label: "Home", connected: true, version: "0.8.3", capabilities: ["listenFilters"] },
      { id: "cabin", connected: false, capabilities: [] },
    ]);
    expect(cat.systems).toHaveLength(2);
    expect(cat.systems.map((s) => `${s.recorder}:${s.shortName}`)).toEqual(["cabin:county", "home:county"]);
    expect(cat.talkgroups).toHaveLength(2);
    expect(cat.talkgroups.find((t) => t.recorder === "home")?.alphaTag).toBe("Dispatch");
  });
});

describe("fromTrpConfig / talkgroupsFromTrp", () => {
  it("builds catalog rows from TRP config and talkgroups messages", () => {
    const rows = new Map([
      ["dcfd", talkgroupsFromTrp("home", "dcfd", [{ number: 101, alphaTag: "Fire", category: "Fire" }])],
    ]);
    const { systems, talkgroups } = fromTrpConfig(
      "home",
      {
        systems: [{ shortName: "dcfd", name: "DC Fire", id: 3, enabled: true }],
        conventional: [{ shortName: "pd", name: "PD", id: 4 }],
      },
      rows,
    );
    expect(systems).toEqual([
      { recorder: "home", shortName: "dcfd", kind: "trunked", name: "DC Fire", id: 3, enabled: true },
      { recorder: "home", shortName: "pd", kind: "conventional", name: "PD", id: 4 },
    ]);
    expect(talkgroups[0]).toMatchObject({ recorder: "home", system: "dcfd", talkgroup: 101, alphaTag: "Fire", group: "Fire" });
  });
});

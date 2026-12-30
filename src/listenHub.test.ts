import { describe, expect, it } from "vitest";
import {
  filterMatches,
  groupByRecorder,
  HUB_AUDIO,
  mergeFiltersForRecorder,
  parseTrpAudioHeader,
  unwrapAudio,
  wrapAudio,
  type HubFilter,
} from "./listenHub.js";

describe("mergeFiltersForRecorder", () => {
  it("returns false for an empty list", () => {
    expect(mergeFiltersForRecorder([])).toBe(false);
  });

  it("unions talkgroups and collapses under a whole-system filter", () => {
    const filters: HubFilter[] = [
      { recorder: "home", system: "dcfd", talkgroup: 101 },
      { recorder: "home", system: "dcfd", talkgroup: 205 },
      { recorder: "home", system: "dcfd", talkgroup: 101 },
    ];
    expect(mergeFiltersForRecorder(filters)).toEqual({
      on: true,
      system: "dcfd",
      talkgroup: null,
      filters: [
        { system: "dcfd", talkgroup: 101 },
        { system: "dcfd", talkgroup: 205 },
      ],
    });

    const withWhole: HubFilter[] = [
      { recorder: "home", system: "dcfd", talkgroup: 101 },
      { recorder: "home", system: "dcfd" },
    ];
    expect(mergeFiltersForRecorder(withWhole)).toEqual({
      on: true,
      system: "dcfd",
      talkgroup: null,
      filters: [{ system: "dcfd" }],
    });
  });

  it("sets system/talkgroup null when filters span systems", () => {
    const filters: HubFilter[] = [
      { recorder: "home", system: "a", talkgroup: 1 },
      { recorder: "home", system: "b", talkgroup: 2 },
    ];
    const got = mergeFiltersForRecorder(filters);
    expect(got).toMatchObject({ on: true, system: null, talkgroup: null });
    expect(got && got !== false && got.filters).toHaveLength(2);
  });
});

describe("groupByRecorder / filterMatches", () => {
  it("groups and matches", () => {
    const filters: HubFilter[] = [
      { recorder: "home", system: "dcfd", talkgroup: 101 },
      { recorder: "cabin", system: "pd" },
    ];
    const g = groupByRecorder(filters);
    expect([...g.keys()].sort()).toEqual(["cabin", "home"]);
    expect(filterMatches(filters, "home", "dcfd", 101)).toBe(true);
    expect(filterMatches(filters, "home", "dcfd", 999)).toBe(false);
    expect(filterMatches(filters, "cabin", "pd", 1)).toBe(true);
  });
});

describe("wrapAudio / parseTrpAudioHeader", () => {
  it("wraps and unwraps a recorder id around a TRP frame", () => {
    const frame = Buffer.alloc(15);
    frame[0] = 2;
    frame.writeUInt16LE(3, 1);
    frame.writeUInt32LE(42, 3);
    frame.writeUInt32LE(101, 7);
    const wrapped = wrapAudio("home", "dcfd", frame);
    expect(wrapped[0]).toBe(HUB_AUDIO);
    const u = unwrapAudio(wrapped);
    expect(u?.recorderId).toBe("home");
    expect(u?.system).toBe("dcfd");
    expect(u?.frame.equals(frame)).toBe(true);
    expect(parseTrpAudioHeader(frame)).toEqual({ systemIndex: 3, talkgroup: 101 });
  });
});

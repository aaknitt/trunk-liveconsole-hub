import { describe, expect, it } from "vitest";
import { parseTrpCalls } from "./live.js";

describe("parseTrpCalls", () => {
  it("maps system index via systemNames and keeps talker sources", () => {
    const index = new Map([[0, "oasiswauk"]]);
    const calls = parseTrpCalls(
      [
        {
          id: 9,
          system: 0,
          systemName: "oasiswauk",
          talkgroup: 58910,
          alphaTag: "WKFDDISPA",
          freqHz: 851_012_500,
          state: "recording",
          sources: [101, 202],
          emergency: false,
          startS: 12.5,
        },
      ],
      index,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      id: 9,
      system: "oasiswauk",
      talkgroup: 58910,
      sources: [101, 202],
      freqHz: 851_012_500,
    });
  });
});

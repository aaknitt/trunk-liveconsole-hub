import { describe, expect, it } from "vitest";
import { recorderWsUrl, slugId } from "./urls.js";

describe("recorderWsUrl", () => {
  it("turns an http dashboard address into ws …/api/ws", () => {
    expect(recorderWsUrl("http://192.168.1.10:8080")).toBe("ws://192.168.1.10:8080/api/ws");
    expect(recorderWsUrl("https://radio.tailnet.ts.net")).toBe("wss://radio.tailnet.ts.net/api/ws");
    expect(recorderWsUrl("192.168.1.10:8080")).toBe("ws://192.168.1.10:8080/api/ws");
  });

  it("keeps an explicit /api/ws path", () => {
    expect(recorderWsUrl("ws://host:8080/api/ws")).toBe("ws://host:8080/api/ws");
  });
});

describe("slugId", () => {
  it("slugifies a label", () => {
    expect(slugId("Home radio")).toBe("home-radio");
    expect(slugId("  ")).toBe("recorder");
  });
});

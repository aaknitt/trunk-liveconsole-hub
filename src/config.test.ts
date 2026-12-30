import { describe, expect, it } from "vitest";
import { validateConfig } from "./config.js";

describe("validateConfig", () => {
  it("accepts a minimal auth-off config", () => {
    const c = validateConfig({
      listen: { host: "127.0.0.1", port: 9090 },
      auth: "off",
      recorders: [{ id: "home", url: "ws://127.0.0.1:8080/api/ws" }],
    });
    expect(c.auth).toBe("off");
    expect(c.recorders[0].id).toBe("home");
    expect(c.recorders[0].token).toBeUndefined();
  });

  it("allows zero recorders (add them in the admin UI)", () => {
    const c = validateConfig({ listen: { port: 9090 }, auth: "off", recorders: [] });
    expect(c.recorders).toEqual([]);
  });

  it("normalizes an http address to ws …/api/ws", () => {
    const c = validateConfig({
      listen: { port: 9090 },
      auth: "off",
      recorders: [{ id: "a", url: "http://10.0.0.2:8080" }],
    });
    expect(c.recorders[0].url).toBe("ws://10.0.0.2:8080/api/ws");
  });

  it("rejects unknown auth and duplicate ids", () => {
    expect(() =>
      validateConfig({
        listen: { port: 1 },
        auth: "google",
        recorders: [{ id: "a", url: "ws://x/api/ws" }],
      }),
    ).toThrow(/auth/);
    expect(() =>
      validateConfig({
        listen: { port: 1 },
        auth: "off",
        recorders: [
          { id: "a", url: "ws://x/api/ws" },
          { id: "a", url: "ws://y/api/ws" },
        ],
      }),
    ).toThrow(/duplicate/);
  });
});

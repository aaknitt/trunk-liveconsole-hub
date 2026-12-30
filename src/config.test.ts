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

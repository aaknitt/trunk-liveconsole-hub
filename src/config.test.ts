import { describe, expect, it } from "vitest";
import { applyEnvOverrides, validateConfig } from "./config.js";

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

  it("accepts bridge-mode recorders with a join token", () => {
    const c = validateConfig({
      listen: { port: 9090 },
      auth: "off",
      recorders: [{ id: "cabin", mode: "bridge", url: "bridge://cabin", bridgeToken: "secret" }],
    });
    expect(c.recorders[0].mode).toBe("bridge");
    expect(c.recorders[0].bridgeToken).toBe("secret");
    expect(c.recorders[0].url).toBe("bridge://cabin");
  });

  it("rejects bridge mode without bridgeToken", () => {
    expect(() =>
      validateConfig({
        listen: { port: 9090 },
        auth: "off",
        recorders: [{ id: "cabin", mode: "bridge" }],
      }),
    ).toThrow(/bridgeToken/);
  });

  it("accepts oidc auth and merges env secrets", () => {
    const base = validateConfig({
      listen: { port: 9090 },
      auth: "oidc",
      admins: ["You@Example.com"],
      oidc: {
        issuer: "https://accounts.google.com",
        redirectUri: "https://trpconsole.radioetcetera.dev/auth/callback",
      },
      recorders: [],
    });
    expect(base.auth).toBe("oidc");
    expect(base.admins).toEqual(["you@example.com"]);
    process.env.GOOGLE_OIDC_CLIENT_ID = "env-id";
    process.env.GOOGLE_OIDC_CLIENT_SECRET = "env-secret";
    process.env.HUB_ADMINS = "admin@example.com";
    try {
      const c = applyEnvOverrides(base);
      expect(c.oidc?.clientId).toBe("env-id");
      expect(c.oidc?.clientSecret).toBe("env-secret");
      expect(c.admins).toEqual(["admin@example.com"]);
    } finally {
      delete process.env.GOOGLE_OIDC_CLIENT_ID;
      delete process.env.GOOGLE_OIDC_CLIENT_SECRET;
      delete process.env.HUB_ADMINS;
    }
  });
});

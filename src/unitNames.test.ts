import { describe, expect, it } from "vitest";
import { compileUnitNames, parseUnitAliases, resolveUnitName, userUnitName, withUnitName } from "./unitNames.js";

describe("userUnitName", () => {
  it("matches an exact unit id", () => {
    const rows = compileUnitNames([{ unit: "1234", name: "Engine 12" }]);
    expect(userUnitName(rows, 1234)).toBe("Engine 12");
  });

  it("applies a regex pattern with groups", () => {
    const rows = compileUnitNames([{ unit: "/^7(\\d{3})$/", name: "Medic $1" }]);
    expect(userUnitName(rows, 7123)).toBe("Medic 123");
  });
});

describe("resolveUnitName", () => {
  const rows = compileUnitNames([{ unit: "10", name: "User Ten" }]);

  it("prefers the user name, then the alias (mode user)", () => {
    expect(resolveUnitName("user", rows, "OTA Ten", 10)).toBe("User Ten");
    expect(resolveUnitName("user", rows, "OTA Other", 99)).toBe("OTA Other");
  });

  it("prefers the alias when mode is ota", () => {
    expect(resolveUnitName("ota", rows, "OTA Ten", 10)).toBe("OTA Ten");
  });
});

describe("withUnitName", () => {
  it("inserts an exact row before patterns", () => {
    const next = withUnitName([{ unit: "/^1/", name: "One $0" }], 5, "Five");
    expect(next[0]).toEqual({ unit: "5", name: "Five" });
  });
});

describe("parseUnitAliases", () => {
  it("keeps the newest alias per unit", () => {
    const csv = "1,old,x,1\n1,new,x,9\n2,two,x,1";
    expect(parseUnitAliases(csv)).toEqual({ 1: "new", 2: "two" });
  });
});

/**
 * Radio unit labels as Trunk Recorder Pro / Live Console 0.1.4 resolve them
 * (docs/api/client.js `unitName` + `userUnitName` + `parseUnitAliases`).
 */

export type UnitNamesMode = "user" | "ota" | "user_only" | "none";

export interface UnitNameRow {
  unit: string;
  name: string;
}

/** Compile unit-name rows once (exact id or `/regex/`). */
export function compileUnitNames(names: readonly UnitNameRow[]): [RegExp, string][] {
  const rows: [RegExp, string][] = [];
  for (const { unit: pat, name } of names) {
    try {
      const re =
        pat.length > 1 && pat.startsWith("/") && pat.endsWith("/")
          ? new RegExp(pat.slice(1, -1))
          : new RegExp(`^${pat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
      rows.push([re, name.replace(/\\(\d+)/g, "$$$1")]);
    } catch {
      /* bad pattern */
    }
  }
  return rows;
}

/** The name `rows` give `unit` (first match; `$1` / `\1` take a pattern's groups), or undefined. */
export function userUnitName(compiled: readonly [RegExp, string][], unit: number): string | undefined {
  const id = String(unit);
  const hit = compiled.find(([re]) => re.test(id));
  return hit ? id.replace(hit[0], hit[1]) : undefined;
}

/**
 * A radio's display name, as the system's `unitNames.mode` picks it:
 * "user" (default) user name then OTA alias; "ota" alias first; "user_only"; "none".
 */
export function resolveUnitName(
  mode: UnitNamesMode | string | undefined,
  compiled: readonly [RegExp, string][],
  alias: string | undefined,
  unit: number,
): string {
  const user = () => userUnitName(compiled, unit);
  const heard = () => (alias ? alias : undefined);
  const m = mode || "user";
  const name =
    m === "ota" ? heard() ?? user() : m === "user_only" ? user() : m === "none" ? undefined : user() ?? heard();
  return name ?? "";
}

/** Edit one exact unit row (ahead of patterns), matching client.js `withUnitName`. */
export function withUnitName(rows: readonly UnitNameRow[], unit: number, name: string): UnitNameRow[] {
  const key = String(unit);
  const rest = rows.filter((r) => r.unit !== key);
  const trimmed = name.trim();
  if (!trimmed) return rest;
  const had = rows.find((r) => r.unit === key);
  const row: UnitNameRow = { unit: key, name: trimmed };
  const at = had ? rows.indexOf(had) : rest.findIndex((r) => r.unit.startsWith("/"));
  const i = at < 0 ? rest.length : at;
  return [...rest.slice(0, i), row, ...rest.slice(i)];
}

/** One CSV line → fields (quotes as in RFC 4180). */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted && ch === '"' && line[i + 1] === '"') {
      cur += '"';
      i++;
    } else if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Talker aliases from a `units` message (unitTagsOTA CSV:
 * `unit,alias,source,time,wacn,sys,tg`) → unit → alias; newest line wins.
 */
export function parseUnitAliases(csv: string): Record<number, string> {
  const out: Record<number, string> = {};
  const when: Record<number, number> = {};
  for (const line of csv.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const [id, alias, , time] = splitCsv(line);
    const unit = parseInt(id, 10);
    const t = parseInt(time, 10) || 0;
    if (!Number.isFinite(unit) || !alias || (when[unit] ?? -1) > t) continue;
    out[unit] = alias;
    when[unit] = t;
  }
  return out;
}

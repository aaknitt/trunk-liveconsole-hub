/** One call on the air, as the hub exposes it to listen clients (TRP CallView subset). */
export interface LiveCall {
  id: number;
  system: string;
  talkgroup: number;
  alphaTag?: string;
  freqHz?: number;
  state?: string;
  reason?: string | null;
  encrypted?: boolean;
  decrypted?: boolean;
  emergency?: boolean;
  startS?: number;
  /** Radio unit ids heard on the call (last is the talker). */
  sources: number[];
  /** Other talkgroups this call is patched with. */
  patched?: { talkgroup: number; alphaTag?: string }[];
}

export interface LiveSnapshot {
  recorder: string;
  nowS: number;
  calls: LiveCall[];
  /** system shortName → unit id → display name */
  units: Record<string, Record<string, string>>;
}

/** Parse TRP `status` message calls (+ optional unit name maps). */
export function parseTrpCalls(
  callsRaw: unknown,
  indexToShort: Map<number, string>,
): LiveCall[] {
  if (!Array.isArray(callsRaw)) return [];
  const out: LiveCall[] = [];
  for (const raw of callsRaw) {
    if (!raw || typeof raw !== "object") continue;
    const c = raw as Record<string, unknown>;
    const id = Number(c.id);
    const talkgroup = Number(c.talkgroup);
    if (!Number.isFinite(id) || !Number.isFinite(talkgroup)) continue;

    let system = typeof c.systemName === "string" ? c.systemName : "";
    if (!system && typeof c.system === "number") system = indexToShort.get(c.system) ?? "";
    if (!system && typeof c.system === "string" && !/^\d+$/.test(c.system)) system = c.system;
    if (!system) continue;

    const sources = Array.isArray(c.sources)
      ? c.sources.map((s) => Number(s)).filter((n) => Number.isFinite(n))
      : [];

    const patched = Array.isArray(c.patched)
      ? c.patched
          .map((p) => {
            if (!p || typeof p !== "object") return null;
            const P = p as Record<string, unknown>;
            const tg = Number(P.talkgroup);
            if (!Number.isFinite(tg)) return null;
            return {
              talkgroup: tg,
              ...(typeof P.alphaTag === "string" ? { alphaTag: P.alphaTag } : {}),
            };
          })
          .filter((x): x is NonNullable<typeof x> => !!x)
      : undefined;

    out.push({
      id,
      system,
      talkgroup,
      sources,
      ...(typeof c.alphaTag === "string" && c.alphaTag ? { alphaTag: c.alphaTag } : {}),
      ...(typeof c.freqHz === "number" ? { freqHz: c.freqHz } : {}),
      ...(typeof c.state === "string" ? { state: c.state } : {}),
      ...(c.reason === null || typeof c.reason === "string" ? { reason: c.reason as string | null } : {}),
      ...(typeof c.encrypted === "boolean" ? { encrypted: c.encrypted } : {}),
      ...(typeof c.decrypted === "boolean" ? { decrypted: c.decrypted } : {}),
      ...(typeof c.emergency === "boolean" ? { emergency: c.emergency } : {}),
      ...(typeof c.startS === "number" ? { startS: c.startS } : {}),
      ...(patched?.length ? { patched } : {}),
    });
  }
  return out;
}

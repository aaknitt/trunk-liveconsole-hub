/** A recorded call as the hub exposes it (TRP StoredCall + recorder id). */
export interface HubCallEntry {
  recorder: string;
  path: string;
  audio?: boolean;
  record: {
    short_name?: string;
    talkgroup: number;
    talkgroup_tag?: string;
    start_time_ms: number;
    call_length_ms: number;
    emergency?: number | boolean;
    encrypted?: number | boolean;
    decrypted?: number | boolean;
    srcList?: { src: number; tag?: string; tag_ota?: string }[];
    patched_talkgroups?: number[];
  };
}

export function parseStoredCall(recorder: string, raw: unknown): HubCallEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  const path = typeof e.path === "string" ? e.path : "";
  if (!path) return null;
  const record = (e.record && typeof e.record === "object" ? e.record : {}) as Record<string, unknown>;
  const talkgroup = Number(record.talkgroup);
  const start = Number(record.start_time_ms ?? record.start_time ?? 0);
  if (!Number.isFinite(talkgroup)) return null;
  const length = Number(record.call_length_ms ?? (typeof record.call_length === "number" ? record.call_length * 1000 : 0));
  const srcList = Array.isArray(record.srcList)
    ? record.srcList
        .map((s) => {
          if (!s || typeof s !== "object") return null;
          const S = s as Record<string, unknown>;
          const src = Number(S.src);
          if (!Number.isFinite(src)) return null;
          return {
            src,
            ...(typeof S.tag === "string" ? { tag: S.tag } : {}),
            ...(typeof S.tag_ota === "string" ? { tag_ota: S.tag_ota } : {}),
          };
        })
        .filter((x): x is NonNullable<typeof x> => !!x)
    : undefined;
  const patched = Array.isArray(record.patched_talkgroups)
    ? record.patched_talkgroups.map((n) => Number(n)).filter((n) => Number.isFinite(n))
    : undefined;

  return {
    recorder,
    path,
    ...(typeof e.audio === "boolean" ? { audio: e.audio } : {}),
    record: {
      talkgroup,
      start_time_ms: Number.isFinite(start) ? start : 0,
      call_length_ms: Number.isFinite(length) ? length : 0,
      ...(typeof record.short_name === "string" ? { short_name: record.short_name } : {}),
      ...(typeof record.talkgroup_tag === "string" ? { talkgroup_tag: record.talkgroup_tag } : {}),
      ...(record.emergency !== undefined ? { emergency: record.emergency as number | boolean } : {}),
      ...(record.encrypted !== undefined ? { encrypted: record.encrypted as number | boolean } : {}),
      ...(record.decrypted !== undefined ? { decrypted: record.decrypted as number | boolean } : {}),
      ...(srcList ? { srcList } : {}),
      ...(patched?.length ? { patched_talkgroups: patched } : {}),
    },
  };
}

export function parseStoredCalls(recorder: string, raw: unknown): HubCallEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((e) => parseStoredCall(recorder, e)).filter((e): e is HubCallEntry => !!e);
}

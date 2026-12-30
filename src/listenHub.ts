/** One filter a client wants on a specific recorder (system = short name). */
export interface HubFilter {
  recorder: string;
  system: string;
  talkgroup?: number;
}

/** What to send upstream as TRP `listen` filters for one recorder. */
export interface UpstreamListen {
  /** False: turn listen off. */
  on: boolean;
  system: string | null;
  talkgroup: number | null;
  filters: { system: string; talkgroup?: number }[];
}

/**
 * Merge several clients' filters for one recorder into one upstream `listen`.
 * A whole-system filter drops talkgroup-only filters on the same system.
 * Empty input → listen off.
 */
export function mergeFiltersForRecorder(filters: readonly HubFilter[]): UpstreamListen | false {
  if (filters.length === 0) return false;

  const raw: { system: string; talkgroup?: number }[] = [];
  for (const f of filters) {
    raw.push(f.talkgroup === undefined ? { system: f.system } : { system: f.system, talkgroup: f.talkgroup });
  }

  const whole = new Set(raw.filter((f) => f.talkgroup === undefined).map((f) => f.system));
  const seen = new Set<string>();
  const out: { system: string; talkgroup?: number }[] = [];
  for (const f of raw) {
    if (f.talkgroup !== undefined && whole.has(f.system)) continue;
    const k = f.talkgroup === undefined ? `${f.system}:*` : `${f.system}:${f.talkgroup}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(f);
  }

  if (out.length === 0) return false;

  let system: string | null = out[0].system;
  let talkgroup: number | null = out[0].talkgroup ?? null;
  for (const f of out.slice(1)) {
    if (f.system !== system) {
      system = null;
      talkgroup = null;
      break;
    }
    if ((f.talkgroup ?? null) !== talkgroup) talkgroup = null;
  }

  return { on: true, system, talkgroup, filters: out };
}

/** Group hub filters by recorder id. */
export function groupByRecorder(filters: readonly HubFilter[]): Map<string, HubFilter[]> {
  const map = new Map<string, HubFilter[]>();
  for (const f of filters) {
    const list = map.get(f.recorder);
    if (list) list.push(f);
    else map.set(f.recorder, [f]);
  }
  return map;
}

/**
 * Whether an audio chunk (by system short name + talkgroup) matches any of a client's filters
 * for that recorder.
 */
export function filterMatches(
  filters: readonly HubFilter[],
  recorder: string,
  system: string,
  talkgroup: number,
): boolean {
  for (const f of filters) {
    if (f.recorder !== recorder) continue;
    if (f.system !== system) continue;
    if (f.talkgroup === undefined || f.talkgroup === talkgroup) return true;
  }
  return false;
}

/** Hub-wrapped TRP binary audio: `H` + u8 idLen + id + u8 sysLen + shortName + original frame. */
export const HUB_AUDIO = 0x48;

export function wrapAudio(recorderId: string, system: string, frame: Buffer): Buffer {
  const id = Buffer.from(recorderId, "utf8");
  const sys = Buffer.from(system, "utf8");
  if (id.length > 255 || sys.length > 255) throw new Error("recorder id or system name too long for audio wrap");
  const out = Buffer.allocUnsafe(3 + id.length + sys.length + frame.length);
  out[0] = HUB_AUDIO;
  out[1] = id.length;
  id.copy(out, 2);
  out[2 + id.length] = sys.length;
  sys.copy(out, 3 + id.length);
  frame.copy(out, 3 + id.length + sys.length);
  return out;
}

export function unwrapAudio(buf: Buffer): { recorderId: string; system: string; frame: Buffer } | null {
  if (buf.length < 3 || buf[0] !== HUB_AUDIO) return null;
  const idLen = buf[1];
  if (buf.length < 3 + idLen) return null;
  const sysLen = buf[2 + idLen];
  if (buf.length < 3 + idLen + sysLen) return null;
  return {
    recorderId: buf.subarray(2, 2 + idLen).toString("utf8"),
    system: buf.subarray(3 + idLen, 3 + idLen + sysLen).toString("utf8"),
    frame: buf.subarray(3 + idLen + sysLen),
  };
}

/** Read system index + talkgroup from a TRP PCM (2) or Opus (3) frame. */
export function parseTrpAudioHeader(frame: Buffer): { systemIndex: number; talkgroup: number } | null {
  if (frame.length < 11) return null;
  const v = frame[0];
  if (v !== 2 && v !== 3) return null;
  return {
    systemIndex: frame.readUInt16LE(1),
    talkgroup: frame.readUInt32LE(7),
  };
}

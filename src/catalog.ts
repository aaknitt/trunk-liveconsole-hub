/** One talkgroup row as the hub exposes it (recorder + system short name). */
export interface CatalogTalkgroup {
  recorder: string;
  system: string;
  talkgroup: number;
  alphaTag?: string;
  description?: string;
  tag?: string;
  group?: string;
  ignore?: boolean;
  priority?: number;
}

/** One system as the hub exposes it. */
export interface CatalogSystem {
  recorder: string;
  shortName: string;
  name?: string;
  id?: number;
  /** `"trunked"` or `"conventional"`. */
  kind: "trunked" | "conventional";
  enabled?: boolean;
}

/** Snapshot of one upstream recorder for merging. */
export interface RecorderSnapshot {
  id: string;
  /** Admin display name (hub config `label`). */
  label?: string;
  connected: boolean;
  version?: string;
  capabilities: string[];
  systems: CatalogSystem[];
  talkgroups: CatalogTalkgroup[];
}

export interface Catalog {
  systems: CatalogSystem[];
  talkgroups: CatalogTalkgroup[];
  recorders: { id: string; label?: string; connected: boolean; version?: string; capabilities: string[] }[];
}

/** Merge every recorder's systems and talkgroups. Systems keep their short names; clients disambiguate with `recorder`. */
export function mergeCatalog(snapshots: readonly RecorderSnapshot[]): Catalog {
  const systems: CatalogSystem[] = [];
  const talkgroups: CatalogTalkgroup[] = [];
  const recorders = snapshots.map((s) => ({
    id: s.id,
    ...(s.label ? { label: s.label } : {}),
    connected: s.connected,
    ...(s.version ? { version: s.version } : {}),
    capabilities: [...s.capabilities],
  }));

  for (const s of snapshots) {
    for (const sys of s.systems) {
      systems.push({ ...sys, recorder: s.id });
    }
    for (const tg of s.talkgroups) {
      talkgroups.push({ ...tg, recorder: s.id });
    }
  }

  systems.sort((a, b) => a.recorder.localeCompare(b.recorder) || a.shortName.localeCompare(b.shortName));
  talkgroups.sort(
    (a, b) => a.recorder.localeCompare(b.recorder) || a.system.localeCompare(b.system) || a.talkgroup - b.talkgroup,
  );

  return { systems, talkgroups, recorders };
}

/** Build catalog systems + talkgroups from a TRP `config` message and `talkgroups` rows. */
export function fromTrpConfig(
  recorderId: string,
  config: {
    systems?: { shortName: string; name?: string; id?: number; enabled?: boolean }[];
    conventional?: { shortName: string; name?: string; id?: number; enabled?: boolean }[];
  } | null,
  talkgroupRows: Map<string, CatalogTalkgroup[]>,
): Pick<RecorderSnapshot, "systems" | "talkgroups"> {
  const systems: CatalogSystem[] = [];
  for (const s of config?.systems ?? []) {
    systems.push({
      recorder: recorderId,
      shortName: s.shortName,
      kind: "trunked",
      ...(s.name !== undefined ? { name: s.name } : {}),
      ...(s.id !== undefined ? { id: s.id } : {}),
      ...(s.enabled !== undefined ? { enabled: s.enabled } : {}),
    });
  }
  for (const s of config?.conventional ?? []) {
    systems.push({
      recorder: recorderId,
      shortName: s.shortName,
      kind: "conventional",
      ...(s.name !== undefined ? { name: s.name } : {}),
      ...(s.id !== undefined ? { id: s.id } : {}),
      ...(s.enabled !== undefined ? { enabled: s.enabled } : {}),
    });
  }
  const talkgroups: CatalogTalkgroup[] = [];
  for (const rows of talkgroupRows.values()) talkgroups.push(...rows);
  return { systems, talkgroups };
}

/** Normalize a TRP `talkgroups` message into catalog rows. */
export function talkgroupsFromTrp(
  recorderId: string,
  system: string,
  rows: {
    number?: number;
    talkgroup?: number;
    alphaTag?: string;
    description?: string;
    tag?: string;
    category?: string;
    group?: string;
    ignore?: boolean;
    priority?: number;
  }[],
): CatalogTalkgroup[] {
  return rows.map((r) => {
    const talkgroup = r.talkgroup ?? r.number ?? 0;
    return {
      recorder: recorderId,
      system,
      talkgroup,
      ...(r.alphaTag !== undefined ? { alphaTag: r.alphaTag } : {}),
      ...(r.description !== undefined ? { description: r.description } : {}),
      ...(r.tag !== undefined ? { tag: r.tag } : {}),
      ...((r.group ?? r.category) !== undefined ? { group: r.group ?? r.category } : {}),
      ...(r.ignore !== undefined ? { ignore: r.ignore } : {}),
      ...(r.priority !== undefined ? { priority: r.priority } : {}),
    };
  });
}

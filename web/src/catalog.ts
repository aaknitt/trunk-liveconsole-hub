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

export interface CatalogSystem {
  recorder: string;
  shortName: string;
  name?: string;
  kind: string;
  enabled?: boolean;
}

export interface Catalog {
  version?: number;
  systems: CatalogSystem[];
  talkgroups: CatalogTalkgroup[];
  recorders: { id: string; connected: boolean; version?: string | null }[];
}

export function tgName(cat: Catalog, recorder: string, system: string, tg: number): string {
  const row = cat.talkgroups.find((t) => t.recorder === recorder && t.system === system && t.talkgroup === tg);
  return row?.alphaTag || `TG ${tg}`;
}

export function systemLabel(cat: Catalog, recorder: string, system: string): string {
  const s = cat.systems.find((x) => x.recorder === recorder && x.shortName === system);
  return s?.name || system;
}

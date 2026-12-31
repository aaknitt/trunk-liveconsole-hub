/**
 * Per-recorder sharing: allowlist grants stacked by audience tier.
 * Effective access for a session is the union of grants that match that audience.
 */

export type Audience = "public" | "logged_in" | "users";

export interface TgRef {
  system: string;
  talkgroup: number;
}

export interface ShareGrant {
  id: string;
  recorderId: string;
  audience: Audience;
  /** Full systems (every talkgroup). */
  systems: string[];
  /** Individual talkgroups (in addition to full systems). */
  talkgroups: TgRef[];
  /**
   * When audience === "users": allowed people by email (lowercase).
   * Prefer one email per grant in the Admin UI; multiple emails still match for legacy rows.
   */
  emails: string[];
  /**
   * Legacy / resolved hub user ids. Still matched for old grants; new Admin UI
   * writes emails only so we never need a hub-wide user directory.
   */
  userIds: string[];
  /** Optional note (“Dan Discord”) — especially useful after an invite is claimed. */
  label?: string;
}

/** Who is asking — anonymous when userId is null. */
export interface Principal {
  userId: string | null;
  email: string | null;
  hubAdmin: boolean;
}

export const anonymousPrincipal = (): Principal => ({ userId: null, email: null, hubAdmin: false });

/** Empty systems + empty talkgroups ⇒ entire recorder. */
export function isFullRecorder(g: ShareGrant): boolean {
  return g.systems.length === 0 && g.talkgroups.length === 0;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function grantMatchesAudience(g: ShareGrant, p: Principal): boolean {
  if (g.audience === "public") return true;
  if (!p.userId) return false;
  if (g.audience === "logged_in") return true;
  if (p.userId && g.userIds.includes(p.userId)) return true;
  const email = p.email ? normalizeEmail(p.email) : "";
  return !!email && g.emails.some((e) => normalizeEmail(e) === email);
}

export function defaultPublicGrant(recorderId: string, id = `grant-${recorderId}-public`): ShareGrant {
  return {
    id,
    recorderId,
    audience: "public",
    systems: [],
    talkgroups: [],
    emails: [],
    userIds: [],
    label: "",
  };
}

export type TgKey = string; // `${system}:${talkgroup}`

export function tgKey(system: string, talkgroup: number): TgKey {
  return `${system}:${talkgroup}`;
}

/** Patches as system → groups of talkgroup numbers that are linked. */
export type PatchIndex = Map<string, number[][]>;

/**
 * Build the set of talkgroup keys a principal may access on one recorder,
 * expanding through standing patches (if A is allowed and patched to B, B is allowed).
 */
export function allowedTgKeys(
  grants: readonly ShareGrant[],
  principal: Principal,
  recorderId: string,
  catalogTgs: readonly { system: string; talkgroup: number }[],
  patches?: PatchIndex,
): Set<TgKey> | "all" {
  const mine = grants.filter((g) => g.recorderId === recorderId && grantMatchesAudience(g, principal));
  if (mine.length === 0) return new Set();
  if (mine.some(isFullRecorder)) return "all";

  const allowed = new Set<TgKey>();
  const fullSystems = new Set<string>();
  for (const g of mine) {
    for (const s of g.systems) fullSystems.add(s);
    for (const t of g.talkgroups) allowed.add(tgKey(t.system, t.talkgroup));
  }
  for (const t of catalogTgs) {
    if (t.system && fullSystems.has(t.system)) allowed.add(tgKey(t.system, t.talkgroup));
  }

  if (patches) expandByPatches(allowed, patches);
  return allowed;
}

/** If any member of a patch group is allowed, add every member. Repeat until stable. */
export function expandByPatches(allowed: Set<TgKey>, patches: PatchIndex): void {
  let grew = true;
  while (grew) {
    grew = false;
    for (const [system, groups] of patches) {
      for (const group of groups) {
        const keys = group.map((tg) => tgKey(system, tg));
        if (!keys.some((k) => allowed.has(k))) continue;
        for (const k of keys) {
          if (!allowed.has(k)) {
            allowed.add(k);
            grew = true;
          }
        }
      }
    }
  }
}

export function mayAccessTg(
  allowed: Set<TgKey> | "all",
  system: string,
  talkgroup: number | undefined,
): boolean {
  if (allowed === "all") return true;
  if (talkgroup === undefined) {
    // Whole-system filter: allow if any TG on that system is allowed.
    const prefix = `${system}:`;
    for (const k of allowed) if (k.startsWith(prefix)) return true;
    return false;
  }
  return allowed.has(tgKey(system, talkgroup));
}

/** Cull a merged catalog to what the principal may see. */
export function filterCatalog<
  S extends { recorder: string; shortName: string },
  T extends { recorder: string; system: string; talkgroup: number },
  R extends { id: string },
  C extends { systems: S[]; talkgroups: T[]; recorders: R[] },
>(catalog: C, grants: readonly ShareGrant[], principal: Principal, patchesByRecorder: Map<string, PatchIndex>): C {
  const byRec = new Map<string, Set<TgKey> | "all">();
  for (const r of catalog.recorders) {
    const tgs = catalog.talkgroups.filter((t) => t.recorder === r.id);
    byRec.set(r.id, allowedTgKeys(grants, principal, r.id, tgs, patchesByRecorder.get(r.id)));
  }

  const talkgroups = catalog.talkgroups.filter((t) => {
    const a = byRec.get(t.recorder) ?? new Set();
    return mayAccessTg(a, t.system, t.talkgroup);
  });

  const systemsWanted = new Set(talkgroups.map((t) => `${t.recorder}|${t.system}`));
  // Full-recorder grants: keep every system even if the catalog has no TG rows yet.
  for (const [recId, a] of byRec) {
    if (a === "all") {
      for (const s of catalog.systems) {
        if (s.recorder === recId) systemsWanted.add(`${recId}|${s.shortName}`);
      }
    }
  }

  const systems = catalog.systems.filter((s) => systemsWanted.has(`${s.recorder}|${s.shortName}`));
  const recIds = new Set([...systems.map((s) => s.recorder), ...talkgroups.map((t) => t.recorder)]);
  // Recorders with a full grant but empty catalog still show in the list.
  for (const [recId, a] of byRec) {
    if (a === "all") recIds.add(recId);
  }
  const recorders = catalog.recorders.filter((r) => recIds.has(r.id));

  return { ...catalog, systems, talkgroups, recorders };
}

/** Drop listen/interest filters the principal is not allowed to use. */
export function filterHubFilters<F extends { recorder: string; system: string; talkgroup?: number }>(
  filters: readonly F[],
  grants: readonly ShareGrant[],
  principal: Principal,
  catalogTgsByRecorder: Map<string, { system: string; talkgroup: number }[]>,
  patchesByRecorder: Map<string, PatchIndex>,
): F[] {
  const cache = new Map<string, Set<TgKey> | "all">();
  const allowedFor = (recorder: string) => {
    let a = cache.get(recorder);
    if (!a) {
      a = allowedTgKeys(
        grants,
        principal,
        recorder,
        catalogTgsByRecorder.get(recorder) ?? [],
        patchesByRecorder.get(recorder),
      );
      cache.set(recorder, a);
    }
    return a;
  };
  return filters.filter((f) => mayAccessTg(allowedFor(f.recorder), f.system, f.talkgroup));
}

/**
 * Cascade selection (instance → system → talkgroup) ↔ ShareGrant systems/talkgroups.
 *
 * Encoding:
 * - whole instance: systems=[], talkgroups=[]
 * - full systems: listed in systems[]; no talkgroups under those systems
 * - partial system: system omitted from systems[]; checked TGs in talkgroups[]
 */

import type { ShareGrant, TgRef } from "./acl.js";

/** Scope for one recorder in one audience/person. */
export interface RecorderScope {
  systems: string[];
  talkgroups: TgRef[];
}

/** Map recorderId → scope. Missing key = no grant for that recorder. */
export type ScopeByRecorder = Record<string, RecorderScope>;

/** UI/tree state for one recorder before encoding. */
export interface TreeRecorderState {
  /** Parent instance checkbox checked (or indeterminate). */
  checked: boolean;
  /** Whole instance (no system/TG narrowing). */
  whole: boolean;
  /** system shortName → fully selected, or set of talkgroup numbers. */
  systems: Record<string, "all" | number[]>;
}

export type TreeState = Record<string, TreeRecorderState>;

export function emptyScope(): RecorderScope {
  return { systems: [], talkgroups: [] };
}

export function isWholeScope(scope: RecorderScope): boolean {
  return scope.systems.length === 0 && scope.talkgroups.length === 0;
}

/** Grant scope → tree state for one recorder (catalog lists known systems/TGs). */
export function scopeToTree(
  scope: RecorderScope | undefined,
  catalogSystems: string[],
  catalogTgs: readonly { system: string; talkgroup: number }[],
): TreeRecorderState {
  if (!scope) {
    return { checked: false, whole: false, systems: {} };
  }
  if (isWholeScope(scope)) {
    return { checked: true, whole: true, systems: {} };
  }
  const systems: Record<string, "all" | number[]> = {};
  for (const s of scope.systems) systems[s] = "all";
  const bySys = new Map<string, number[]>();
  for (const t of scope.talkgroups) {
    const list = bySys.get(t.system) ?? [];
    list.push(t.talkgroup);
    bySys.set(t.system, list);
  }
  for (const [sys, tgs] of bySys) {
    if (systems[sys] === "all") continue;
    const known = catalogTgs.filter((t) => t.system === sys).map((t) => t.talkgroup);
    const uniq = [...new Set(tgs)].sort((a, b) => a - b);
    if (known.length > 0 && uniq.length >= known.length && known.every((n) => uniq.includes(n))) {
      systems[sys] = "all";
    } else {
      systems[sys] = uniq;
    }
  }
  // Touch catalog systems so the UI can show unchecked siblings when expanded.
  for (const s of catalogSystems) {
    if (!(s in systems)) {
      // leave absent = unchecked
    }
  }
  return { checked: true, whole: false, systems };
}

/** Tree state → grant scope. Returns null if nothing selected. */
export function treeToScope(state: TreeRecorderState | undefined): RecorderScope | null {
  if (!state?.checked) return null;
  if (state.whole) return emptyScope();
  const systems: string[] = [];
  const talkgroups: TgRef[] = [];
  for (const [sys, sel] of Object.entries(state.systems)) {
    if (sel === "all") {
      systems.push(sys);
    } else if (Array.isArray(sel) && sel.length > 0) {
      for (const talkgroup of sel) talkgroups.push({ system: sys, talkgroup });
    }
  }
  if (systems.length === 0 && talkgroups.length === 0) {
    // Checked instance with no children ⇒ treat as whole (catalog may be empty).
    return emptyScope();
  }
  systems.sort();
  talkgroups.sort((a, b) => a.system.localeCompare(b.system) || a.talkgroup - b.talkgroup);
  return { systems, talkgroups };
}

export function treeToScopeByRecorder(tree: TreeState): ScopeByRecorder {
  const out: ScopeByRecorder = {};
  for (const [recorderId, state] of Object.entries(tree)) {
    const scope = treeToScope(state);
    if (scope) out[recorderId] = scope;
  }
  return out;
}

export function scopeByRecorderToTree(
  scopes: ScopeByRecorder,
  catalog: {
    systems: readonly { recorder: string; shortName: string }[];
    talkgroups: readonly { recorder: string; system: string; talkgroup: number }[];
  },
): TreeState {
  const recorderIds = new Set<string>([
    ...Object.keys(scopes),
    ...catalog.systems.map((s) => s.recorder),
    ...catalog.talkgroups.map((t) => t.recorder),
  ]);
  const tree: TreeState = {};
  for (const id of recorderIds) {
    const sysNames = catalog.systems.filter((s) => s.recorder === id).map((s) => s.shortName);
    const tgs = catalog.talkgroups
      .filter((t) => t.recorder === id)
      .map((t) => ({ system: t.system, talkgroup: t.talkgroup }));
    tree[id] = scopeToTree(scopes[id], sysNames, tgs);
  }
  return tree;
}

/** Build a ShareGrant from audience + scope. */
export function grantFromScope(
  recorderId: string,
  audience: ShareGrant["audience"],
  scope: RecorderScope,
  opts?: { id?: string; email?: string; label?: string },
): ShareGrant {
  return {
    id: opts?.id || "",
    recorderId,
    audience,
    systems: [...scope.systems],
    talkgroups: scope.talkgroups.map((t) => ({ system: t.system, talkgroup: t.talkgroup })),
    emails: audience === "users" && opts?.email ? [opts.email] : [],
    userIds: [],
    label: audience === "users" ? (opts?.label ?? "").trim() : "",
  };
}

/**
 * Collapse grants for one audience into ScopeByRecorder.
 * For users audience, pass email to pick that person's grants only.
 */
export function grantsToScopeByRecorder(
  grants: readonly ShareGrant[],
  audience: ShareGrant["audience"],
  email?: string,
): ScopeByRecorder {
  const out: ScopeByRecorder = {};
  const wantEmail = email?.trim().toLowerCase();
  for (const g of grants) {
    if (g.audience !== audience) continue;
    if (audience === "users") {
      if (!wantEmail) continue;
      const emails = g.emails.map((e) => e.trim().toLowerCase()).filter(Boolean);
      if (!emails.includes(wantEmail)) continue;
    }
    const prev = out[g.recorderId];
    if (!prev) {
      out[g.recorderId] = {
        systems: [...g.systems],
        talkgroups: g.talkgroups.map((t) => ({ system: t.system, talkgroup: t.talkgroup })),
      };
      continue;
    }
    // Union if multiple grants for same recorder/audience (legacy).
    const sys = new Set([...prev.systems, ...g.systems]);
    const tgKey = (t: TgRef) => `${t.system}:${t.talkgroup}`;
    const tgs = new Map<string, TgRef>();
    for (const t of prev.talkgroups) tgs.set(tgKey(t), t);
    for (const t of g.talkgroups) tgs.set(tgKey(t), t);
    // If either side was whole-recorder, stay whole.
    if (isWholeScope(prev) || isWholeScope({ systems: g.systems, talkgroups: g.talkgroups })) {
      out[g.recorderId] = emptyScope();
    } else {
      out[g.recorderId] = {
        systems: [...sys].sort(),
        talkgroups: [...tgs.values()].sort(
          (a, b) => a.system.localeCompare(b.system) || a.talkgroup - b.talkgroup,
        ),
      };
    }
  }
  return out;
}

export interface PersonSharing {
  email: string;
  label: string;
  scopes: ScopeByRecorder;
}

/** Collect unique people (emails) from users grants across recorders. */
export function peopleFromGrants(grants: readonly ShareGrant[]): PersonSharing[] {
  const byEmail = new Map<string, PersonSharing>();
  for (const g of grants) {
    if (g.audience !== "users") continue;
    for (const raw of g.emails) {
      const email = raw.trim().toLowerCase();
      if (!email) continue;
      let person = byEmail.get(email);
      if (!person) {
        person = { email, label: g.label?.trim() || "", scopes: {} };
        byEmail.set(email, person);
      } else if (!person.label && g.label?.trim()) {
        person.label = g.label.trim();
      }
      const scope: RecorderScope = {
        systems: [...g.systems],
        talkgroups: g.talkgroups.map((t) => ({ system: t.system, talkgroup: t.talkgroup })),
      };
      const prev = person.scopes[g.recorderId];
      if (!prev) {
        person.scopes[g.recorderId] = scope;
      } else if (isWholeScope(prev) || isWholeScope(scope)) {
        person.scopes[g.recorderId] = emptyScope();
      } else {
        const sys = new Set([...prev.systems, ...scope.systems]);
        const tgMap = new Map<string, TgRef>();
        for (const t of [...prev.talkgroups, ...scope.talkgroups]) {
          tgMap.set(`${t.system}:${t.talkgroup}`, t);
        }
        person.scopes[g.recorderId] = {
          systems: [...sys].sort(),
          talkgroups: [...tgMap.values()].sort(
            (a, b) => a.system.localeCompare(b.system) || a.talkgroup - b.talkgroup,
          ),
        };
      }
    }
  }
  return [...byEmail.values()].sort((a, b) => a.email.localeCompare(b.email));
}

/**
 * Rebuild the full grant list for one recorder from section scopes.
 * people[] entries that mention this recorder become users grants.
 */
export function rebuildGrantsForRecorder(
  recorderId: string,
  publicScope: RecorderScope | undefined,
  loggedInScope: RecorderScope | undefined,
  people: readonly PersonSharing[],
): ShareGrant[] {
  const grants: ShareGrant[] = [];
  if (publicScope) {
    grants.push(grantFromScope(recorderId, "public", publicScope));
  }
  if (loggedInScope) {
    grants.push(grantFromScope(recorderId, "logged_in", loggedInScope));
  }
  for (const p of people) {
    const scope = p.scopes[recorderId];
    if (!scope) continue;
    const email = p.email.trim().toLowerCase();
    if (!email) continue;
    grants.push(
      grantFromScope(recorderId, "users", scope, {
        email,
        label: p.label?.trim() || "",
      }),
    );
  }
  return grants;
}

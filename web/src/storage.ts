import type { CardConfig } from "./cards.ts";

export interface Layout {
  cards: CardConfig[];
  muted: boolean;
  compact: boolean;
}

const KEY = "liveconsole-hub-layout";
const PRESETS = "liveconsole-hub-presets";

export function loadLayout(): Layout {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { cards: [], muted: false, compact: false };
    const v = JSON.parse(raw) as Layout;
    return {
      cards: Array.isArray(v.cards) ? v.cards : [],
      muted: !!v.muted,
      compact: !!v.compact,
    };
  } catch {
    return { cards: [], muted: false, compact: false };
  }
}

export function saveLayout(layout: Layout): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(layout));
    return true;
  } catch {
    return false;
  }
}

export interface Preset {
  name: string;
  layout: Layout;
}

export function listPresets(): Preset[] {
  try {
    const v = JSON.parse(localStorage.getItem(PRESETS) || "[]") as Preset[];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export function savePreset(name: string, layout: Layout): boolean {
  try {
    const all = listPresets().filter((p) => p.name !== name);
    all.push({ name, layout });
    all.sort((a, b) => a.name.localeCompare(b.name));
    localStorage.setItem(PRESETS, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

export function deletePreset(name: string): void {
  localStorage.setItem(PRESETS, JSON.stringify(listPresets().filter((p) => p.name !== name)));
}

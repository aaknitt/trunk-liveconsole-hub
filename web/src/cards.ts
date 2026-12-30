import { tgKey, type CardMode, type ScanOptions } from "./scan.ts";

export type { CardMode };

export interface CardTg {
  recorder: string;
  system: string;
  tg: number;
  priority: number;
}

export interface CardConfig {
  id: string;
  title: string;
  mode: CardMode;
  talkgroups: CardTg[];
  volume: number;
  pan: number;
  audioOn: boolean;
  collapsed: boolean;
  resume: boolean;
}

export const DEFAULT_PRIORITY = 5;
export const MAX_CARDS = 24;

export const keyOf = (t: CardTg) => tgKey(t.recorder, t.system, t.tg);

export const isScan = (c: Pick<CardConfig, "mode">) => c.mode !== "single";

export function newId(): string {
  return crypto.randomUUID().slice(0, 8);
}

export function newCard(id: string, mode: CardMode, talkgroups: CardTg[], title = ""): CardConfig {
  return {
    id,
    title,
    mode,
    talkgroups: mode === "single" ? talkgroups.slice(0, 1) : talkgroups,
    volume: 1,
    pan: 0,
    audioOn: false,
    collapsed: true,
    resume: true,
  };
}

export function scanOptions(c: CardConfig): ScanOptions {
  return { mode: c.mode, tgs: c.talkgroups.map((t) => ({ key: keyOf(t), priority: t.priority })), resume: c.resume };
}

export function cardName(c: CardConfig, nameOf: (recorder: string, system: string, tg: number) => string): string {
  if (c.title.trim()) return c.title.trim();
  if (c.talkgroups.length === 0) return "Empty card";
  if (c.talkgroups.length === 1) return nameOf(c.talkgroups[0].recorder, c.talkgroups[0].system, c.talkgroups[0].tg);
  return `${c.talkgroups.length} talkgroups`;
}

export function reorder(cards: CardConfig[], id: string, over: string, side: "before" | "after"): CardConfig[] {
  const from = cards.findIndex((c) => c.id === id);
  let to = cards.findIndex((c) => c.id === over);
  if (from < 0 || to < 0 || from === to) return cards;
  const next = cards.slice();
  const [item] = next.splice(from, 1);
  if (from < to) to -= 1;
  next.splice(side === "after" ? to + 1 : to, 0, item);
  return next;
}

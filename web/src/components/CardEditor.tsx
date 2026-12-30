import { useMemo, useState } from "preact/hooks";
import { DEFAULT_PRIORITY, keyOf, newCard, newId, type CardConfig, type CardMode, type CardTg } from "../cards.ts";
import { systemLabel, type Catalog } from "../catalog.ts";

const MODES: { id: CardMode; label: string; hint: string }[] = [
  { id: "single", label: "One talkgroup", hint: "Plays one talkgroup." },
  { id: "scan", label: "Scan", hint: "Plays calls from the talkgroups you pick, first come, first served." },
  { id: "priority", label: "Priority scan", hint: "As Scan, but a higher-priority talkgroup takes over at once." },
];

export function CardEditor({
  catalog,
  initial,
  onSave,
  onCancel,
}: {
  catalog: Catalog;
  initial: CardConfig | null;
  onSave(c: CardConfig): void;
  onCancel(): void;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [mode, setMode] = useState<CardMode>(initial?.mode ?? "single");
  const [picked, setPicked] = useState<CardTg[]>(initial?.talkgroups ?? []);
  const [resume, setResume] = useState(initial?.resume ?? true);
  const [find, setFind] = useState("");

  const groups = useMemo(() => {
    const map = new Map<string, { recorder: string; system: string; label: string; rows: typeof catalog.talkgroups }>();
    for (const t of catalog.talkgroups) {
      if (t.ignore) continue;
      const k = `${t.recorder}|${t.system}`;
      if (!map.has(k)) {
        map.set(k, {
          recorder: t.recorder,
          system: t.system,
          label: `${t.recorder} · ${systemLabel(catalog, t.recorder, t.system)}`,
          rows: [],
        });
      }
      map.get(k)!.rows.push(t);
    }
    return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [catalog]);

  const pickedBy = new Map(picked.map((t) => [keyOf(t), t]));
  const f = find.trim().toLowerCase();
  const matches = (alpha: string, desc: string, tg: number) =>
    !f || String(tg).includes(f) || `${alpha} ${desc}`.toLowerCase().includes(f);

  const choose = (recorder: string, system: string, tg: number, on: boolean) => {
    const row = { recorder, system, tg, priority: DEFAULT_PRIORITY };
    if (mode === "single") return setPicked(on ? [row] : []);
    const k = keyOf(row);
    setPicked(on ? [...picked.filter((t) => keyOf(t) !== k), row] : picked.filter((t) => keyOf(t) !== k));
  };

  const changeMode = (m: CardMode) => {
    setMode(m);
    if (m === "single") setPicked(picked.slice(0, 1));
  };

  const ready = picked.length > 0 && (mode !== "single" || picked.length === 1);
  const save = () => {
    const base = initial ?? newCard(newId(), mode, picked);
    onSave({ ...base, title: title.trim(), mode, talkgroups: mode === "single" ? picked.slice(0, 1) : picked, resume });
  };

  return (
    <div class="overlay" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div class="dialog" role="dialog" aria-modal="true" aria-label={initial ? "Edit card" : "New card"}>
        <h2>{initial ? "Edit card" : "New card"}</h2>
        <div class="dialog-body">
          <div class="grid2">
            <label class="field">
              <span class="field-label">Name (optional)</span>
              <input value={title} maxLength={80} placeholder="Shown at the top of the card" onInput={(e) => setTitle(e.currentTarget.value)} />
            </label>
            <div class="field">
              <span class="field-label">What it plays</span>
              <div class="seg" role="group" aria-label="Mode">
                {MODES.map((m) => (
                  <button type="button" key={m.id} class={mode === m.id ? "on" : ""} aria-pressed={mode === m.id} onClick={() => changeMode(m.id)}>
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <p class="field-hint" style={{ margin: 0 }}>
            {MODES.find((m) => m.id === mode)?.hint}
            {mode === "priority" && " Priority 9 is heard before 1."}
          </p>
          {mode === "priority" && (
            <label class="toggle">
              <input type="checkbox" checked={resume} onChange={(e) => setResume(e.currentTarget.checked)} />
              <span>Go back to a call that was interrupted, if it's still on the air</span>
            </label>
          )}

          <input class="search" placeholder="Find a talkgroup by name or number…" value={find} onInput={(e) => setFind(e.currentTarget.value)} aria-label="Find a talkgroup" />

          {groups.length === 0 && <p class="empty">No talkgroups in the hub catalog yet. Add a recorder under Admin and wait until it connects.</p>}

          {groups.map((g) => {
            const rows = g.rows.filter((t) => matches(t.alphaTag || "", t.description || "", t.talkgroup));
            if (rows.length === 0) return null;
            return (
              <div class="tg-system" key={`${g.recorder}|${g.system}`}>
                <div class="tg-system-head">
                  <b>{g.label}</b>
                  <span class="muted small">{rows.length}</span>
                </div>
                <div class="tg-grid">
                  {rows.map((t) => {
                    const row: CardTg = { recorder: t.recorder, system: t.system, tg: t.talkgroup, priority: DEFAULT_PRIORITY };
                    const k = keyOf(row);
                    const on = pickedBy.has(k);
                    const prio = pickedBy.get(k)?.priority ?? DEFAULT_PRIORITY;
                    return (
                      <label class="tg-cell" key={k}>
                        <input
                          type={mode === "single" ? "radio" : "checkbox"}
                          name={mode === "single" ? "single-tg" : undefined}
                          checked={on}
                          onChange={(e) => choose(t.recorder, t.system, t.talkgroup, e.currentTarget.checked)}
                        />
                        <span class="tg-cell-name" title={t.description || ""}>
                          {t.alphaTag || `TG ${t.talkgroup}`}
                          <span class="muted"> · {t.talkgroup}</span>
                        </span>
                        {mode === "priority" && on && (
                          <input
                            class="prio"
                            type="number"
                            min={1}
                            max={9}
                            value={prio}
                            onInput={(e) => {
                              const priority = Math.min(9, Math.max(1, Number(e.currentTarget.value) || DEFAULT_PRIORITY));
                              setPicked(picked.map((x) => (keyOf(x) === k ? { ...x, priority } : x)));
                            }}
                          />
                        )}
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" class="btn primary" disabled={!ready} onClick={save}>
            {initial ? "Save" : "Add card"}
          </button>
        </div>
      </div>
    </div>
  );
}

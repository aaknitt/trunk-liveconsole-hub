import { useEffect, useRef, useState } from "preact/hooks";
import { AudioOut } from "./audio.ts";
import { keyOf, MAX_CARDS, newCard, newId, reorder, scanOptions, type CardConfig } from "./cards.ts";
import { Card } from "./components/Card.tsx";
import { CardEditor } from "./components/CardEditor.tsx";
import { Menu } from "./components/Menu.tsx";
import { HubClient } from "./hubClient.ts";
import { ScanController } from "./scan.ts";
import { deletePreset, listPresets, loadLayout, saveLayout, savePreset, type Layout, type Preset } from "./storage.ts";

export function App() {
  const [layout, setLayout] = useState<Layout>(() => loadLayout());
  const [allowed, setAllowed] = useState(false);
  const [editing, setEditing] = useState<CardConfig | "new" | null>(null);
  const [tick, setTick] = useState(0);
  const [playing, setPlaying] = useState<Record<string, number>>({});
  const [presets, setPresets] = useState<Preset[]>(() => listPresets());
  const [drag, setDrag] = useState<{ id: string; over: string | null; side: "before" | "after" } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [, bump] = useState(0);

  const hub = useRef<HubClient | null>(null);
  const audio = useRef(new AudioOut());
  const scans = useRef(new Map<string, ScanController>());
  const cardsRef = useRef(layout.cards);
  const mutedRef = useRef(layout.muted);
  const allowedRef = useRef(allowed);
  cardsRef.current = layout.cards;
  mutedRef.current = layout.muted;
  allowedRef.current = allowed;

  if (!hub.current) {
    hub.current = new HubClient();
    hub.current.onChange = () => bump((n) => n + 1);
  }

  function scanFor(cfg: CardConfig): ScanController {
    let s = scans.current.get(cfg.id);
    if (!s) {
      s = new ScanController(scanOptions(cfg));
      scans.current.set(cfg.id, s);
    } else s.configure(scanOptions(cfg));
    return s;
  }

  function syncFilters() {
    const filters = [];
    for (const c of layout.cards) {
      if (!c.audioOn || !allowed) continue;
      for (const t of c.talkgroups) filters.push({ recorder: t.recorder, system: t.system, talkgroup: t.tg });
    }
    hub.current?.setFilters(filters);
  }

  useEffect(() => {
    const client = hub.current!;
    client.onChunk = (chunk) => {
      const now = performance.now();
      let any = false;
      for (const cfg of cardsRef.current) {
        if (!cfg.audioOn || !allowedRef.current) continue;
        const match = cfg.talkgroups.find((t) => t.recorder === chunk.recorder && t.system === chunk.system && t.tg === chunk.talkgroup);
        if (!match) continue;
        const d = scanFor(cfg).feed(keyOf(match), now);
        if (d.play) {
          if (!mutedRef.current) audio.current.play(chunk.pcm, cfg.volume, cfg.pan);
          setPlaying((p) => ({ ...p, [cfg.id]: now }));
          any = true;
        }
      }
      if (any) setTick((t) => t + 1);
    };
    client.connect();
    const iv = setInterval(() => {
      const now = performance.now();
      for (const cfg of cardsRef.current) scanFor(cfg).tick(now);
      setTick((t) => t + 1);
    }, 400);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    if (!saveLayout(layout)) setNotice("This browser wouldn't keep the layout.");
    syncFilters();
  }, [layout, allowed]);

  useEffect(() => {
    audio.current.setMuted(layout.muted);
  }, [layout.muted]);

  const update = (id: string, patch: Partial<CardConfig>) => setLayout((l) => ({ ...l, cards: l.cards.map((c) => (c.id === id ? { ...c, ...patch } : c)) }));

  const allowSound = () => {
    audio.current.ensure();
    setAllowed(true);
  };

  const connected = hub.current.connected;
  const catalog = hub.current.catalog;

  return (
    <div class="app">
      <header class="topbar">
        <div class="brand">
          <span class="logo" aria-hidden="true" />
          <h1>Live console</h1>
          <span class={`pill ${connected ? "ok" : "bad"}`}>{connected ? "Hub connected" : "Connecting…"}</span>
          <a class="btn ghost small" href="/admin">
            Admin
          </a>
        </div>
        <div class="row">
          <button type="button" class={`btn${layout.muted ? " primary" : ""}`} aria-pressed={layout.muted} onClick={() => setLayout({ ...layout, muted: !layout.muted })}>
            {layout.muted ? "Muted" : "Mute all"}
          </button>
          <Menu label="Layouts ▾" title="Saved layouts" className="btn">
            {(close) => (
              <>
                <button type="button" role="menuitem" onClick={() => (close(), setLayout({ ...layout, compact: !layout.compact }))}>
                  {layout.compact ? "✓ Compact cards" : "Compact cards"}
                </button>
                <hr />
                <button
                  type="button"
                  role="menuitem"
                  disabled={!layout.cards.length}
                  onClick={() => {
                    close();
                    const name = prompt("Save this layout as…", "")?.trim();
                    if (!name) return;
                    if (presets.some((p) => p.name === name) && !confirm(`Replace "${name}"?`)) return;
                    savePreset(name, layout);
                    setPresets(listPresets());
                  }}
                >
                  Save this layout as…
                </button>
                {presets.map((p) => (
                  <div class="preset-row" key={p.name}>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        close();
                        if (layout.cards.length && !confirm(`Replace cards with "${p.name}"?`)) return;
                        setLayout(p.layout);
                      }}
                    >
                      {p.name}
                    </button>
                    <button
                      type="button"
                      class="icon-btn"
                      onClick={() => {
                        deletePreset(p.name);
                        setPresets(listPresets());
                      }}
                    >
                      ✕
                    </button>
                  </div>
                ))}
                <hr />
                <button
                  type="button"
                  role="menuitem"
                  class="danger"
                  disabled={!layout.cards.length}
                  onClick={() => {
                    close();
                    if (confirm("Remove every card?")) setLayout({ ...layout, cards: [] });
                  }}
                >
                  Remove all cards
                </button>
              </>
            )}
          </Menu>
          <button type="button" class="btn primary" disabled={layout.cards.length >= MAX_CARDS || !connected} onClick={() => setEditing("new")}>
            Add card
          </button>
        </div>
      </header>

      {notice && (
        <div class="banner subtle">
          {notice}
          <button type="button" class="btn small" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </div>
      )}

      {!allowed && layout.cards.some((c) => c.audioOn) && (
        <div class="banner">
          <span>Click once so this page can play sound.</span>
          <button type="button" class="btn primary" onClick={allowSound}>
            Start audio
          </button>
        </div>
      )}

      {connected && catalog.recorders.length === 0 && (
        <div class="banner">
          <span>No recorders yet. Add a Trunk Recorder Pro under Admin.</span>
          <a class="btn primary" href="/admin">
            Open Admin
          </a>
        </div>
      )}

      {!layout.cards.length && (
        <p class="empty">
          No cards yet. Press <strong>Add card</strong> to pick talkgroups from the hub catalog — same idea as Live Console.
        </p>
      )}

      <div class={`cards${layout.compact ? " compact" : ""}`}>
        {layout.cards.map((cfg, i) => {
          const scan = scanFor(cfg);
          const isPlaying = cfg.audioOn && allowed && (playing[cfg.id] ?? 0) > performance.now() - 1500;
          return (
            <Card
              key={cfg.id}
              cfg={cfg}
              catalog={catalog}
              scan={scan}
              tick={tick}
              audioAllowed={allowed}
              playing={isPlaying}
              compact={layout.compact}
              first={i === 0}
              last={i === layout.cards.length - 1}
              dragging={drag?.id === cfg.id}
              dropSide={drag && drag.over === cfg.id ? drag.side : null}
              onChange={(patch) => update(cfg.id, patch)}
              onToggleAudio={() => {
                if (!allowed) allowSound();
                const next = !cfg.audioOn;
                update(cfg.id, { audioOn: next });
                if (!next) scan.reset();
              }}
              onEdit={() => setEditing(cfg)}
              onRemove={() => {
                if (!confirm("Remove this card?")) return;
                setLayout((l) => ({ ...l, cards: l.cards.filter((c) => c.id !== cfg.id) }));
                scans.current.delete(cfg.id);
              }}
              onMove={(by) => {
                setLayout((l) => {
                  const j = l.cards.findIndex((c) => c.id === cfg.id);
                  const k = j + by;
                  if (k < 0 || k >= l.cards.length) return l;
                  const cards = l.cards.slice();
                  const [item] = cards.splice(j, 1);
                  cards.splice(k, 0, item);
                  return { ...l, cards };
                });
              }}
              onDragStart={() => setDrag({ id: cfg.id, over: null, side: "after" })}
              onDragEnd={() => setDrag(null)}
              onDragOver={(side) => setDrag((d) => (d ? { ...d, over: cfg.id, side } : d))}
              onDrop={() => {
                if (!drag?.over) return;
                setLayout((l) => ({ ...l, cards: reorder(l.cards, drag.id, drag.over!, drag.side) }));
                setDrag(null);
              }}
              onHold={() => {
                scan.hold(!scan.held);
                setTick((t) => t + 1);
              }}
              onSkip={() => {
                if (scan.current) scan.skip(scan.current, performance.now());
                setTick((t) => t + 1);
              }}
              onClearSkips={() => {
                scan.clearSkips();
                setTick((t) => t + 1);
              }}
            />
          );
        })}
      </div>

      {editing && (
        <CardEditor
          catalog={catalog}
          initial={editing === "new" ? null : editing}
          onCancel={() => setEditing(null)}
          onSave={(cfg) => {
            if (editing === "new") setLayout((l) => ({ ...l, cards: [...l.cards, { ...newCard(newId(), cfg.mode, cfg.talkgroups), ...cfg }] }));
            else update(cfg.id, cfg);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

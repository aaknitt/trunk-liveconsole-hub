import { cardName, isScan, type CardConfig } from "../cards.ts";
import { tgName, type Catalog } from "../catalog.ts";
import { ScanController, splitKey } from "../scan.ts";
import { Menu } from "./Menu.tsx";

const MODE_LABEL = { single: "", scan: "Scan", priority: "PRI" } as const;
const DRAG_TYPE = "application/x-liveconsole-card";

export function Card(p: {
  cfg: CardConfig;
  catalog: Catalog;
  scan: ScanController;
  tick: number;
  audioAllowed: boolean;
  playing: boolean;
  compact: boolean;
  first: boolean;
  last: boolean;
  dragging: boolean;
  dropSide: "before" | "after" | null;
  onChange(patch: Partial<CardConfig>): void;
  onToggleAudio(): void;
  onEdit(): void;
  onRemove(): void;
  onMove(by: -1 | 1): void;
  onDragStart(): void;
  onDragEnd(): void;
  onDragOver(side: "before" | "after"): void;
  onDrop(): void;
  onHold(): void;
  onSkip(): void;
  onClearSkips(): void;
}) {
  const { cfg, catalog, scan } = p;
  void p.tick;
  const scanning = isScan(cfg);
  const name = cardName(cfg, (r, s, n) => tgName(catalog, r, s, n));
  const held = scan.held;
  const current = scan.current;
  const skipped = [...scan.skipped];
  const sys =
    (current && splitKey(current).system) || (held && splitKey(held).system) || cfg.talkgroups[0]?.system || "";
  const recorder = (current && splitKey(current).recorder) || cfg.talkgroups[0]?.recorder || "";

  let label: string;
  let sub = "\u00a0";
  let idle = true;
  if (!cfg.audioOn) {
    label = cfg.title.trim() || "AUDIO OFF";
  } else if (current) {
    const k = splitKey(current);
    label = tgName(catalog, k.recorder, k.system, k.talkgroup);
    sub = `${k.recorder} · TG ${k.talkgroup}`;
    idle = false;
  } else if (held) {
    const k = splitKey(held);
    label = cfg.title.trim() || "HELD";
    sub = `On ${tgName(catalog, k.recorder, k.system, k.talkgroup)}`;
  } else if (scanning) {
    label = cfg.title.trim() || "SCANNING";
  } else {
    label = cfg.title.trim() || name;
    if (cfg.talkgroups[0]) sub = `${cfg.talkgroups[0].recorder} · ${cfg.talkgroups[0].system}`;
  }

  const tags = (
    <>
      {!p.audioAllowed && cfg.audioOn && <span class="scan-status off">Click to start</span>}
      {scanning && (
        <span class={`badge warn${held ? " hold" : ""}`} title={held ? "Held on one talkgroup" : cfg.mode === "priority" ? "Priority scan" : "Scan"}>
          {held ? "HOLD" : MODE_LABEL[cfg.mode]}
        </span>
      )}
    </>
  );

  return (
    <section
      class={`panel card${p.compact ? " compact" : ""}${p.playing ? " playing" : ""}${p.dragging ? " dragging" : ""}${p.dropSide ? ` drop-${p.dropSide}` : ""}`}
      aria-label={name}
      onDragOver={(e) => {
        if (!e.dataTransfer?.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        p.onDragOver(e.clientX < r.left + r.width / 2 ? "before" : "after");
      }}
      onDrop={(e) => {
        if (!e.dataTransfer?.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        p.onDrop();
      }}
    >
      <div class="card-head">
        <span
          class="drag-handle"
          draggable
          title="Drag to reorder"
          onDragStart={(e) => {
            e.dataTransfer?.setData(DRAG_TYPE, cfg.id);
            p.onDragStart();
          }}
          onDragEnd={() => p.onDragEnd()}
        >
          ⋮⋮
        </span>
        <span class={`led${p.playing ? " blink" : ""}`} style={{ color: p.playing ? "var(--ok)" : "var(--muted)" }} />
        <span class="card-title" title={cfg.title || name}>
          {recorder || "Card"}
          {sys ? ` · ${sys}` : ""}
        </span>
        <button type="button" class={`audio-btn${cfg.audioOn ? " on" : ""}`} onClick={() => p.onToggleAudio()}>
          {cfg.audioOn ? "Audio on" : "Audio off"}
        </button>
        <Menu label="▾" title="Card menu" className="icon-btn">
          {(close) => (
            <>
              <button type="button" role="menuitem" onClick={() => (close(), p.onEdit())}>
                Edit…
              </button>
              <button type="button" role="menuitem" disabled={p.first} onClick={() => (close(), p.onMove(-1))}>
                Move earlier
              </button>
              <button type="button" role="menuitem" disabled={p.last} onClick={() => (close(), p.onMove(1))}>
                Move later
              </button>
              <hr />
              <button type="button" role="menuitem" class="danger" onClick={() => (close(), p.onRemove())}>
                Remove card
              </button>
            </>
          )}
        </Menu>
        <button type="button" class="icon-btn big" title={cfg.collapsed ? "Expand" : "Collapse"} onClick={() => p.onChange({ collapsed: !cfg.collapsed })}>
          {cfg.collapsed ? "▸" : "▾"}
        </button>
      </div>

      <div class={`scan-display${p.compact ? " compact" : ""}${idle ? " idle" : ""}`}>
        <div class="scan-top">
          <span class="scan-sys">{sys || "—"}</span>
          <span class="spacer" />
          {tags}
        </div>
        <div class={`scan-label${idle && scanning && !held ? " state scanning" : ""}${held && idle ? " state held" : ""}`}>{label}</div>
        <div class="scan-sub">{sub}</div>
        {!p.compact && (
          <div class="scan-fields">
            <div>
              <dt>Mode</dt>
              <dd>{cfg.mode === "single" ? "One TG" : cfg.mode === "priority" ? "Priority" : "Scan"}</dd>
            </div>
            <div>
              <dt>Talkgroups</dt>
              <dd>{cfg.talkgroups.length}</dd>
            </div>
            <div>
              <dt>Recorder</dt>
              <dd>{recorder || "—"}</dd>
            </div>
          </div>
        )}
      </div>

      {scanning && (
        <div class="scan-grid">
          <button type="button" class={`scan-btn${held ? " on" : ""}`} disabled={!scan.canHold} onClick={() => p.onHold()}>
            <span class="lbl">{held ? "Scan" : "Hold"}</span>
          </button>
          <button type="button" class="scan-btn" disabled={!current} onClick={() => p.onSkip()}>
            <span class="lbl">Skip TG</span>
          </button>
          <button type="button" class="scan-btn" disabled={skipped.length === 0} onClick={() => p.onClearSkips()}>
            <span class="lbl">Clear skips</span>
            {skipped.length > 0 && <span class="cnt">{skipped.length}</span>}
          </button>
        </div>
      )}

      <div class="sliders">
        <span>Vol</span>
        <input type="range" min={0} max={1} step={0.01} value={cfg.volume} onInput={(e) => p.onChange({ volume: Number(e.currentTarget.value) })} />
        {(!p.compact || !cfg.collapsed) && (
          <>
            <span>Pan</span>
            <input
              class="pan"
              type="range"
              min={-1}
              max={1}
              step={0.01}
              value={cfg.pan}
              onInput={(e) => p.onChange({ pan: Number(e.currentTarget.value) })}
              onDblClick={() => p.onChange({ pan: 0 })}
            />
          </>
        )}
      </div>

      {!cfg.collapsed && skipped.length > 0 && (
        <div class="card-extra">
          <div class="chips">
            {skipped.map((k) => {
              const s = splitKey(k);
              return (
                <span class="chip skipped" key={k}>
                  {tgName(catalog, s.recorder, s.system, s.talkgroup)}
                </span>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

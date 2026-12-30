const connEl = document.getElementById("conn");
const catalogEl = document.getElementById("catalog");
const emptyEl = document.getElementById("empty");
const findEl = document.getElementById("find");
const audioBtn = document.getElementById("audioBtn");
const selCount = document.getElementById("selCount");
const playHint = document.getElementById("playHint");

/** @type {Map<string, { recorder: string, system: string, talkgroup: number, alphaTag?: string, description?: string }>} */
const selected = new Map();
let catalog = { systems: [], talkgroups: [], recorders: [] };
let ws;
let audioCtx;
let nextTime = 0;
let audioOn = false;

function wsUrl() {
  const u = new URL("/ws", location.href);
  u.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return u.toString();
}

function connect() {
  ws = new WebSocket(wsUrl());
  ws.binaryType = "arraybuffer";
  connEl.textContent = "connecting…";
  connEl.className = "pill";

  ws.onopen = () => {
    connEl.textContent = "connected";
    connEl.className = "pill ok";
    pushListen();
  };
  ws.onclose = () => {
    connEl.textContent = "disconnected — retrying";
    connEl.className = "pill bad";
    setTimeout(connect, 2000);
  };
  ws.onerror = () => {};

  ws.onmessage = (ev) => {
    if (typeof ev.data !== "string") {
      if (audioOn) playFrame(ev.data);
      return;
    }
    const msg = JSON.parse(ev.data);
    if (msg.type === "catalog") {
      catalog = msg;
      render();
    }
  };
}

function keyOf(t) {
  return `${t.recorder}|${t.system}|${t.talkgroup}`;
}

function render() {
  const q = findEl.value.trim().toLowerCase();
  const connected = new Map((catalog.recorders || []).map((r) => [r.id, r.connected]));
  const sysName = new Map();
  for (const s of catalog.systems || []) sysName.set(`${s.recorder}|${s.shortName}`, s.name || s.shortName);

  const tgs = (catalog.talkgroups || []).filter((t) => {
    if (t.ignore) return false;
    if (!q) return true;
    const blob = `${t.recorder} ${t.system} ${t.talkgroup} ${t.alphaTag || ""} ${t.description || ""} ${t.tag || ""} ${t.group || ""}`.toLowerCase();
    return blob.includes(q);
  });

  const grouped = new Map();
  for (const t of tgs) {
    const gk = `${t.recorder}::${t.system}`;
    if (!grouped.has(gk)) grouped.set(gk, []);
    grouped.get(gk).push(t);
  }

  catalogEl.innerHTML = "";
  if ((catalog.recorders || []).length === 0) {
    emptyEl.hidden = false;
    emptyEl.textContent = "No recorders yet. Open Admin and add a Trunk Recorder Pro.";
  } else if (grouped.size === 0) {
    emptyEl.hidden = false;
    emptyEl.textContent = q
      ? "No talkgroups match."
      : "Connected recorders have no talkgroups yet (still connecting, or none configured).";
  } else {
    emptyEl.hidden = true;
  }

  for (const [gk, rows] of grouped) {
    const [recorder, system] = gk.split("::");
    const details = document.createElement("details");
    details.className = "tg-block panel";
    details.open = !q || rows.length < 40;

    const sum = document.createElement("summary");
    const recPill = document.createElement("span");
    recPill.className = `pill ${connected.get(recorder) ? "ok" : "bad"}`;
    recPill.textContent = recorder;
    const title = document.createTextNode(` ${sysName.get(`${recorder}|${system}`) || system} `);
    const count = document.createElement("span");
    count.className = "hint";
    count.textContent = `${rows.length} talkgroups`;
    sum.append(recPill, title, count);
    details.append(sum);

    const box = document.createElement("div");
    box.className = "tg-rows";
    for (const t of rows) {
      const row = document.createElement("div");
      row.className = "tg-row";
      const check = document.createElement("input");
      check.type = "checkbox";
      const id = `tg-${keyOf(t).replace(/\|/g, "-")}`;
      check.id = id;
      check.checked = selected.has(keyOf(t));
      check.onchange = () => {
        if (check.checked) selected.set(keyOf(t), { ...t });
        else selected.delete(keyOf(t));
        updateSel();
        pushListen();
      };
      const name = document.createElement("label");
      name.htmlFor = id;
      name.textContent = t.alphaTag || `TG ${t.talkgroup}`;
      if (t.description) name.title = t.description;
      const numEl = document.createElement("span");
      numEl.className = "num";
      numEl.textContent = String(t.talkgroup);
      row.append(check, name, numEl);
      box.append(row);
    }
    details.append(box);
    catalogEl.append(details);
  }
  updateSel();
}

function updateSel() {
  selCount.textContent = `${selected.size} selected`;
}

function pushListen() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const filters = [...selected.values()].map((t) => ({
    recorder: t.recorder,
    system: t.system,
    talkgroup: t.talkgroup,
  }));
  if (filters.length === 0) {
    ws.send(JSON.stringify({ type: "listen", on: false }));
    return;
  }
  ws.send(JSON.stringify({ type: "listen", on: true, filters }));
}

audioBtn.onclick = async () => {
  if (!audioCtx) audioCtx = new AudioContext({ sampleRate: 8000 });
  if (audioCtx.state === "suspended") await audioCtx.resume();
  audioOn = true;
  nextTime = audioCtx.currentTime + 0.05;
  audioBtn.textContent = "Audio on";
  audioBtn.disabled = true;
  playHint.textContent = "Playing live audio for selected talkgroups.";
  pushListen();
};

function playFrame(buf) {
  const bytes = new Uint8Array(buf);
  if (bytes.length < 3 || bytes[0] !== 0x48) return;
  const idLen = bytes[1];
  const frame = bytes.subarray(2 + idLen);
  if (frame.length < 11 || frame[0] !== 2) return;
  const samples = new Float32Array((frame.length - 11) >> 1);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(11 + 2 * i, true) / 32768;
  if (!audioCtx || samples.length === 0) return;
  const node = audioCtx.createBufferSource();
  const buffer = audioCtx.createBuffer(1, samples.length, 8000);
  buffer.copyToChannel(samples, 0);
  node.buffer = buffer;
  node.connect(audioCtx.destination);
  const start = Math.max(audioCtx.currentTime + 0.02, nextTime);
  node.start(start);
  nextTime = start + buffer.duration;
}

findEl.oninput = () => render();
connect();

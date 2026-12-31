const listEl = document.getElementById("list");
const emptyEl = document.getElementById("empty");
const form = document.getElementById("form");
const errEl = document.getElementById("err");
const okEl = document.getElementById("ok");
const editId = document.getElementById("editId");
const formTitle = document.getElementById("formTitle");
const saveBtn = document.getElementById("saveBtn");
const cancelBtn = document.getElementById("cancelBtn");
const modeEl = document.getElementById("mode");
const modeHint = document.getElementById("modeHint");
const sharePanel = document.getElementById("sharePanel");
const shareGrants = document.getElementById("shareGrants");
const shareTitle = document.getElementById("shareTitle");
const shareErr = document.getElementById("shareErr");
const shareOk = document.getElementById("shareOk");

let me = { auth: "off", user: null };
let sharingFor = null;
let draftAccess = [];
let lastBridgeConfig = null;

const MODE_HINTS = {
  pull:
    "The hub connects to Trunk Recorder Pro. TRP must be reachable from this server (public port, Tailscale, or tunnel). Use a View access token whenever it is exposed beyond your LAN.",
  bridge:
    "An agent on the TRP machine connects to this hub. No inbound ports on the TRP network. After save, click Download bridge.json on that instance (panel below the list).",
};

function showErr(msg) {
  errEl.hidden = !msg;
  errEl.textContent = msg || "";
  okEl.hidden = true;
}
function showOk(msg) {
  okEl.hidden = !msg;
  okEl.textContent = msg || "";
  errEl.hidden = true;
}
function showShareErr(msg) {
  shareErr.hidden = !msg;
  shareErr.textContent = msg || "";
  shareOk.hidden = true;
}
function showShareOk(msg) {
  shareOk.hidden = !msg;
  shareOk.textContent = msg || "";
  shareErr.hidden = true;
}

async function loadMe() {
  const r = await fetch("/api/me", { credentials: "same-origin" });
  me = await r.json();
  const pill = document.getElementById("authPill");
  pill.textContent = me.auth === "oidc" ? (me.user ? `signed in · ${me.user.email}` : "oidc · signed out") : "auth off";
  document.getElementById("signInLink").hidden = me.auth !== "oidc" || !!me.user;
  document.getElementById("signOutLink").hidden = me.auth !== "oidc" || !me.user;
  const lead = document.getElementById("lead");
  if (me.auth === "oidc") {
    lead.textContent = me.user?.hubAdmin
      ? "You are a hub admin: add/edit Trunk Recorder Pro connections. Instance owners set sharing for their own instances."
      : me.user
        ? "Signed in. You only see instances you own. Hub admins manage connections; you can edit sharing on yours."
        : "Sign in to see your instances. Nothing is listed while signed out.";
  }
}

function signedInForAdmin() {
  return me.auth !== "oidc" || !!me.user;
}

async function load() {
  if (!signedInForAdmin()) {
    render([]);
    emptyEl.hidden = false;
    emptyEl.textContent = "Sign in to see your Trunk Recorder Pro instances.";
    document.getElementById("formPanel").hidden = true;
    hideBridgeConfig();
    return;
  }
  const r = await fetch("/api/recorders", { credentials: "same-origin" });
  if (r.status === 401) {
    render([]);
    emptyEl.hidden = false;
    emptyEl.textContent = "Sign in to see your Trunk Recorder Pro instances.";
    document.getElementById("formPanel").hidden = true;
    return;
  }
  const data = await r.json();
  emptyEl.textContent = "None yet — add one below.";
  render(data.recorders || []);
}

function canManageConnection() {
  return me.auth !== "oidc" || me.user?.hubAdmin;
}

function canEditSharing(rec) {
  if (me.auth !== "oidc") return true;
  if (!me.user) return false;
  if (rec.ownerId === me.user.id) return true;
  return !!me.user.hubAdmin && !rec.ownerId;
}

function selectedMode() {
  return modeEl.value === "bridge" ? "bridge" : "pull";
}

function syncModeFields() {
  const bridge = selectedMode() === "bridge";
  document.getElementById("pullFields").hidden = bridge;
  document.getElementById("bridgeFields").hidden = !bridge;
  document.getElementById("address").required = !bridge;
  modeHint.textContent = MODE_HINTS[selectedMode()];
}

modeEl.addEventListener("change", syncModeFields);

function render(recorders) {
  listEl.innerHTML = "";
  emptyEl.hidden = recorders.length > 0;
  document.getElementById("formPanel").hidden = !canManageConnection();
  for (const rec of recorders) {
    const li = document.createElement("li");
    const meta = document.createElement("div");
    meta.className = "meta";
    const mode = rec.mode === "bridge" ? "bridge" : "pull";
    const where = mode === "bridge" ? "bridge agent → this hub" : rec.url;
    meta.innerHTML = `<strong>${escapeHtml(rec.label)}</strong><span>${escapeHtml(rec.id)} · ${escapeHtml(mode)} · ${escapeHtml(where)}</span>`;
    const pill = document.createElement("span");
    pill.className = `pill ${rec.connected ? "ok" : "bad"}`;
    pill.textContent = rec.connected ? `connected${rec.version ? " · " + rec.version : ""}` : "not connected";
    const actions = document.createElement("div");
    actions.className = "row";
    if (canManageConnection()) {
      const edit = document.createElement("button");
      edit.className = "btn";
      edit.type = "button";
      edit.textContent = "Edit";
      edit.onclick = () => startEdit(rec);
      const del = document.createElement("button");
      del.className = "btn danger";
      del.type = "button";
      del.textContent = "Remove";
      del.onclick = () => remove(rec.id);
      actions.append(edit, del);
      if (mode === "bridge") {
        const dl = document.createElement("button");
        dl.className = "btn primary";
        dl.type = "button";
        dl.textContent = "Download bridge.json";
        dl.onclick = () => downloadBridgeConfig(rec.id, rec.label);
        actions.append(dl);
      }
    }
    if (canEditSharing(rec)) {
      const share = document.createElement("button");
      share.className = "btn";
      share.type = "button";
      share.textContent = "Sharing…";
      share.onclick = () => openSharing(rec);
      actions.append(share);
    }
    li.append(meta, pill, actions);
    listEl.append(li);
  }
}

function parseScopeFields(systemsStr, talkgroupsStr) {
  const systems = String(systemsStr || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const talkgroups = String(talkgroupsStr || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const i = pair.lastIndexOf(":");
      if (i < 0) throw new Error(`bad talkgroup "${pair}" (use system:number)`);
      const system = pair.slice(0, i);
      const talkgroup = Number(pair.slice(i + 1));
      if (!system || !Number.isInteger(talkgroup)) throw new Error(`bad talkgroup "${pair}"`);
      return { system, talkgroup };
    });
  return { systems, talkgroups };
}

function scopeSummary(systemsStr, talkgroupsStr) {
  try {
    const { systems, talkgroups } = parseScopeFields(systemsStr, talkgroupsStr);
    if (!systems.length && !talkgroups.length) return "whole instance";
    return [
      ...systems.map((s) => `system:${s}`),
      ...talkgroups.map((t) => `${t.system}:${t.talkgroup}`),
    ].join(", ");
  } catch {
    return "(invalid scope)";
  }
}

function emptyScope() {
  return { systems: "", talkgroups: "" };
}

async function openSharing(rec) {
  sharingFor = rec;
  sharePanel.hidden = false;
  shareTitle.textContent = `Sharing — ${rec.label}`;
  showShareErr("");
  showShareOk("");
  const [gr, ir] = await Promise.all([
    fetch(`/api/recorders/${encodeURIComponent(rec.id)}/grants`, { credentials: "same-origin" }),
    me.auth === "oidc"
      ? fetch(`/api/recorders/${encodeURIComponent(rec.id)}/invites`, { credentials: "same-origin" })
      : Promise.resolve(null),
  ]);
  const gdata = await gr.json();
  if (!gr.ok) {
    showShareErr(gdata.error || gr.statusText);
    return;
  }
  draftAccess = [];
  for (const g of gdata.grants || []) {
    if (g.audience === "public" || g.audience === "logged_in") {
      draftAccess.push({
        kind: g.audience,
        id: g.id,
        systems: (g.systems || []).join(", "),
        talkgroups: (g.talkgroups || []).map((t) => `${t.system}:${t.talkgroup}`).join(", "),
      });
    } else if (g.audience === "users") {
      const email = (g.emails && g.emails[0]) || "";
      if (!email) continue;
      draftAccess.push({
        kind: "email",
        id: g.id,
        email,
        label: g.label || "",
        systems: (g.systems || []).join(", "),
        talkgroups: (g.talkgroups || []).map((t) => `${t.system}:${t.talkgroup}`).join(", "),
      });
    }
  }
  if (ir) {
    const idata = await ir.json();
    if (ir.ok) {
      for (const inv of idata.invites || []) {
        if (!inv.pending) continue;
        draftAccess.push({
          kind: "invite",
          token: inv.token,
          label: inv.label || "",
          url: inv.url,
          expiresAt: inv.expiresAt,
          systems: (inv.systems || []).join(", "),
          talkgroups: (inv.talkgroups || []).map((t) => `${t.system}:${t.talkgroup}`).join(", "),
        });
      }
    }
  }
  if (!draftAccess.length) {
    draftAccess.push({ kind: "public", id: "", ...emptyScope() });
  }
  renderAccessEditor();
}

function renderAccessEditor() {
  shareGrants.innerHTML = "";
  draftAccess.forEach((row, i) => {
    const box = document.createElement("div");
    box.className = "callout";
    box.style.marginBottom = "10px";
    const kindLabel =
      row.kind === "public"
        ? "Public"
        : row.kind === "logged_in"
          ? "All logged-in users"
          : row.kind === "email"
            ? "Email"
            : "Invite link (pending)";
    let identityHtml = "";
    if (row.kind === "email") {
      identityHtml = `
        <label class="field">Email
          <input data-field="email" data-i="${i}" value="${escapeHtml(row.email)}" placeholder="friend@example.com" autocomplete="off" />
        </label>
        <label class="field">Note (optional)
          <input data-field="label" data-i="${i}" value="${escapeHtml(row.label)}" placeholder="Dan Discord" autocomplete="off" />
        </label>`;
    } else if (row.kind === "invite") {
      identityHtml = `
        <label class="field">Note (who is this for?)
          <input data-field="label" data-i="${i}" value="${escapeHtml(row.label)}" placeholder="Dan Discord" autocomplete="off" />
        </label>
        <p class="hint">Shown on this row until they claim; then the email appears and keeps this note.</p>`;
      if (row.url) {
        identityHtml += `
          <label class="field">Link
            <input readonly value="${escapeHtml(row.url)}" style="font-family:monospace;font-size:0.85rem" />
          </label>
          <p class="hint">Expires ${escapeHtml(new Date(row.expiresAt).toLocaleString())} · ${escapeHtml(scopeSummary(row.systems, row.talkgroups))}</p>
          <div class="row" style="margin-bottom:8px">
            <button class="btn" type="button" data-copy-inv="${escapeHtml(row.url)}">Copy link</button>
            <button class="btn danger" type="button" data-revoke-inv="${escapeHtml(row.token)}">Revoke</button>
          </div>`;
      } else {
        identityHtml += `
          <div class="row" style="margin-bottom:8px">
            <button class="btn primary" type="button" data-create-inv="${i}">Create link</button>
          </div>`;
      }
    }
    box.innerHTML = `
      <strong style="display:block;margin-bottom:8px">${escapeHtml(kindLabel)}</strong>
      ${identityHtml}
      <label class="field">Systems (comma-separated; blank with talkgroups = whole instance)
        <input data-field="systems" data-i="${i}" value="${escapeHtml(row.systems)}" />
      </label>
      <label class="field">Talkgroups (system:number)
        <input data-field="talkgroups" data-i="${i}" value="${escapeHtml(row.talkgroups)}" />
      </label>
      <div class="row">
        <button class="btn" type="button" data-copy-scope="${i}">Copy scope to new…</button>
        <button class="btn danger" type="button" data-remove="${i}">Remove</button>
      </div>
    `;
    shareGrants.append(box);
  });

  shareGrants.querySelectorAll("input[data-field]").forEach((el) => {
    el.oninput = () => {
      draftAccess[Number(el.dataset.i)][el.dataset.field] = el.value;
    };
  });
  shareGrants.querySelectorAll("button[data-remove]").forEach((el) => {
    el.onclick = () => {
      draftAccess.splice(Number(el.dataset.remove), 1);
      renderAccessEditor();
    };
  });
  shareGrants.querySelectorAll("button[data-copy-scope]").forEach((el) => {
    el.onclick = () => copyScopeToNew(Number(el.dataset.copyScope));
  });
  shareGrants.querySelectorAll("button[data-create-inv]").forEach((el) => {
    el.onclick = () => createInviteRow(Number(el.dataset.createInv));
  });
  shareGrants.querySelectorAll("button[data-copy-inv]").forEach((el) => {
    el.onclick = async () => {
      try {
        await navigator.clipboard.writeText(el.dataset.copyInv);
        showShareOk("Invite link copied.");
      } catch {
        showShareErr("Could not copy — select the URL and copy manually.");
      }
    };
  });
  shareGrants.querySelectorAll("button[data-revoke-inv]").forEach((el) => {
    el.onclick = () => revokeInviteToken(el.dataset.revokeInv);
  });
}

function copyScopeToNew(i) {
  const src = draftAccess[i];
  const which = prompt('Copy scope to: type "email" or "invite"', "email");
  if (!which) return;
  const w = which.trim().toLowerCase();
  if (w === "email") {
    const emails = prompt("Email(s), comma-separated", "");
    if (emails == null) return;
    const list = emails
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.length) return;
    for (const email of list) {
      draftAccess.push({
        kind: "email",
        id: "",
        email,
        label: "",
        systems: src.systems,
        talkgroups: src.talkgroups,
      });
    }
  } else if (w === "invite") {
    const labels = prompt("Notes for each invite, comma-separated (one per link)", "Friend");
    if (labels == null) return;
    const list = labels
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.length) list.push("");
    for (const label of list) {
      draftAccess.push({
        kind: "invite",
        label,
        systems: src.systems,
        talkgroups: src.talkgroups,
      });
    }
  } else {
    showShareErr("Enter email or invite");
    return;
  }
  renderAccessEditor();
}

async function createInviteRow(i) {
  if (!sharingFor) return;
  showShareErr("");
  const row = draftAccess[i];
  try {
    if (!row.label.trim()) {
      throw new Error("Add a short note so you know who this invite is for");
    }
    const scope = parseScopeFields(row.systems, row.talkgroups);
    const r = await fetch(`/api/recorders/${encodeURIComponent(sharingFor.id)}/invites`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: row.label.trim(), ...scope }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    draftAccess[i] = {
      kind: "invite",
      token: data.invite.token,
      label: data.invite.label || row.label,
      url: data.invite.url,
      expiresAt: data.invite.expiresAt,
      systems: row.systems,
      talkgroups: row.talkgroups,
    };
    showShareOk(`Invite ready for “${data.invite.label || "link"}” — single-use · ${data.invite.scope}`);
    renderAccessEditor();
  } catch (err) {
    showShareErr(err.message || String(err));
  }
}

async function revokeInviteToken(token) {
  if (!sharingFor) return;
  showShareErr("");
  try {
    const r = await fetch(
      `/api/recorders/${encodeURIComponent(sharingFor.id)}/invites/${encodeURIComponent(token)}`,
      { method: "DELETE", credentials: "same-origin" },
    );
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    draftAccess = draftAccess.filter((row) => !(row.kind === "invite" && row.token === token));
    showShareOk("Invite revoked.");
    renderAccessEditor();
  } catch (err) {
    showShareErr(err.message || String(err));
  }
}

document.getElementById("addEmailBtn").onclick = () => {
  const emails = prompt("Email(s) to add, comma-separated", "");
  if (emails == null) return;
  const list = emails
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const scope = draftAccess[0]
    ? { systems: draftAccess[0].systems, talkgroups: draftAccess[0].talkgroups }
    : emptyScope();
  for (const email of list) {
    draftAccess.push({ kind: "email", id: "", email, label: "", ...scope });
  }
  if (list.length) renderAccessEditor();
};

document.getElementById("addInviteBtn").onclick = () => {
  const labels = prompt("Notes for each invite, comma-separated", "");
  if (labels == null) return;
  const list = labels
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!list.length) list.push("");
  const scope = draftAccess[0]
    ? { systems: draftAccess[0].systems, talkgroups: draftAccess[0].talkgroups }
    : emptyScope();
  for (const label of list) {
    draftAccess.push({ kind: "invite", label, ...scope });
  }
  renderAccessEditor();
};

document.getElementById("addPublicBtn").onclick = () => {
  draftAccess.push({ kind: "public", id: "", ...emptyScope() });
  renderAccessEditor();
};

document.getElementById("addLoggedInBtn").onclick = () => {
  draftAccess.push({ kind: "logged_in", id: "", ...emptyScope() });
  renderAccessEditor();
};

document.getElementById("saveGrantsBtn").onclick = async () => {
  if (!sharingFor) return;
  showShareErr("");
  try {
    const grants = [];
    for (const row of draftAccess) {
      if (row.kind === "invite") continue;
      const { systems, talkgroups } = parseScopeFields(row.systems, row.talkgroups);
      if (row.kind === "public" || row.kind === "logged_in") {
        grants.push({
          ...(row.id ? { id: row.id } : {}),
          audience: row.kind,
          systems,
          talkgroups,
          emails: [],
          label: "",
        });
      } else if (row.kind === "email") {
        const email = row.email.trim().toLowerCase();
        if (!email) throw new Error("each email row needs an address");
        grants.push({
          ...(row.id ? { id: row.id } : {}),
          audience: "users",
          systems,
          talkgroups,
          emails: [email],
          label: (row.label || "").trim(),
        });
      }
    }
    const r = await fetch(`/api/recorders/${encodeURIComponent(sharingFor.id)}/grants`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ grants }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    showShareOk("Sharing saved.");
    await openSharing(sharingFor);
  } catch (err) {
    showShareErr(err.message || String(err));
  }
};

function startEdit(rec) {
  editId.value = rec.id;
  formTitle.textContent = `Edit “${rec.label}”`;
  saveBtn.textContent = "Save changes";
  cancelBtn.hidden = false;
  document.getElementById("label").value = rec.label;
  modeEl.value = rec.mode === "bridge" ? "bridge" : "pull";
  syncModeFields();
  document.getElementById("address").value =
    modeEl.value === "bridge" ? "" : rec.url.replace(/^ws/, "http").replace(/\/api\/ws$/, "");
  document.getElementById("token").value = "";
  document.getElementById("rotateBridgeToken").checked = false;
  document.getElementById("tokenHint").textContent = rec.hasToken
    ? "A token is already saved. Leave blank to keep it, or paste a new trp_… secret to replace it."
    : "In TRP: Setup → Access → View user → New token. Recommended whenever TRP is reachable beyond your LAN.";
  showErr("");
}

function clearForm() {
  editId.value = "";
  formTitle.textContent = "Add Trunk Recorder Pro";
  saveBtn.textContent = "Add instance";
  cancelBtn.hidden = true;
  form.reset();
  modeEl.value = "pull";
  syncModeFields();
  document.getElementById("tokenHint").textContent =
    "In TRP: Setup → Access → turn Sign-in on → create a View user → New token. Paste the trp_… secret. Recommended whenever TRP is exposed beyond your LAN. When editing, leave blank to keep the existing token.";
}

function hideBridgeConfig() {
  lastBridgeConfig = null;
  document.getElementById("bridgeConfigPanel").hidden = true;
  document.getElementById("bridgeConfigOut").textContent = "";
}

function showBridgeConfig(config, label) {
  lastBridgeConfig = config;
  const panel = document.getElementById("bridgeConfigPanel");
  document.getElementById("bridgeConfigName").textContent = label || config.recorderId || "instance";
  document.getElementById("bridgeConfigOut").textContent = JSON.stringify(config, null, 2);
  panel.hidden = false;
  panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function triggerJsonDownload(config, filename) {
  const blob = new Blob([JSON.stringify(config, null, 2) + "\n"], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename || "bridge.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(a.href);
}

async function downloadBridgeConfig(id, label) {
  showErr("");
  try {
    const r = await fetch(`/api/recorders/${encodeURIComponent(id)}/bridge-config`, {
      credentials: "same-origin",
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    showBridgeConfig(data.bridge.config, label || id);
    showOk(`bridge.json ready — click Download in the blue panel (or Copy).`);
  } catch (err) {
    showErr(err.message || String(err));
  }
}

document.getElementById("bridgeDownloadBtn").onclick = () => {
  if (!lastBridgeConfig) return;
  const id = lastBridgeConfig.recorderId || "bridge";
  triggerJsonDownload(lastBridgeConfig, `bridge-${id}.json`);
  showOk(`Downloaded bridge-${id}.json`);
};

document.getElementById("bridgeCopyBtn").onclick = async () => {
  if (!lastBridgeConfig) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(lastBridgeConfig, null, 2) + "\n");
    showOk("Copied bridge.json to clipboard.");
  } catch {
    showErr("Could not copy — select the text in the panel instead.");
  }
};

document.getElementById("bridgeHideBtn").onclick = () => hideBridgeConfig();

cancelBtn.onclick = () => {
  clearForm();
  showErr("");
};

form.onsubmit = async (e) => {
  e.preventDefault();
  showErr("");
  const editing = editId.value;
  const mode = selectedMode();
  const label = document.getElementById("label").value.trim();
  const body = { label, mode };
  if (mode === "pull") {
    body.address = document.getElementById("address").value.trim();
    body.token = document.getElementById("token").value.trim();
  } else if (editing && document.getElementById("rotateBridgeToken").checked) {
    body.rotateBridgeToken = true;
  }
  if (editing && mode === "pull") {
    body.keepToken = !body.token;
  }
  try {
    const r = await fetch(editing ? `/api/recorders/${encodeURIComponent(editing)}` : "/api/recorders", {
      method: editing ? "PUT" : "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    await load();
    if (data.bridge?.config) {
      showBridgeConfig(data.bridge.config, label);
      showOk(
        editing
          ? "Saved as Bridge. Use Download bridge.json in the blue panel (or the button on the instance row)."
          : "Added as Bridge. Use Download bridge.json in the blue panel — put that file on the TRP machine.",
      );
    } else {
      hideBridgeConfig();
      clearForm();
      showOk(editing ? "Saved." : "Added — watch for “connected” above.");
    }
  } catch (err) {
    showErr(err.message || String(err));
  }
};

async function remove(id) {
  if (!confirm(`Remove Trunk Recorder Pro “${id}”? Listeners will lose its talkgroups.`)) return;
  const r = await fetch(`/api/recorders/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "same-origin",
  });
  const data = await r.json();
  if (!r.ok) {
    showErr(data.error || r.statusText);
    return;
  }
  showOk("Removed.");
  hideBridgeConfig();
  if (sharingFor?.id === id) {
    sharePanel.hidden = true;
    sharingFor = null;
  }
  await load();
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

syncModeFields();
await loadMe();
await load();
setInterval(() => load().catch(() => {}), 5000);

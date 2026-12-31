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
let draftGrants = [];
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

let cachedInvites = [];

function parseGrantScope(g) {
  const systems = g.systems
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const talkgroups = g.talkgroups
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

async function openSharing(rec) {
  sharingFor = rec;
  sharePanel.hidden = false;
  shareTitle.textContent = `Sharing — ${rec.label}`;
  showShareErr("");
  showShareOk("");
  const r = await fetch(`/api/recorders/${encodeURIComponent(rec.id)}/grants`, { credentials: "same-origin" });
  const data = await r.json();
  if (!r.ok) {
    showShareErr(data.error || r.statusText);
    return;
  }
  draftGrants = (data.grants || []).map((g) => ({
    id: g.id,
    audience: g.audience,
    systems: (g.systems || []).join(", "),
    talkgroups: (g.talkgroups || []).map((t) => `${t.system}:${t.talkgroup}`).join(", "),
    emails: (g.emails || []).join(", "),
    lastInviteUrl: "",
  }));
  if (!draftGrants.length) {
    draftGrants.push({ id: "", audience: "public", systems: "", talkgroups: "", emails: "", lastInviteUrl: "" });
  }
  await loadInvites();
  renderGrantEditor();
}

async function loadInvites() {
  cachedInvites = [];
  if (!sharingFor || me.auth !== "oidc") return;
  try {
    const r = await fetch(`/api/recorders/${encodeURIComponent(sharingFor.id)}/invites`, {
      credentials: "same-origin",
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    cachedInvites = data.invites || [];
  } catch (err) {
    showShareErr(err.message || String(err));
  }
}

async function revokeInvite(token) {
  if (!sharingFor) return;
  showShareErr("");
  try {
    const r = await fetch(
      `/api/recorders/${encodeURIComponent(sharingFor.id)}/invites/${encodeURIComponent(token)}`,
      { method: "DELETE", credentials: "same-origin" },
    );
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    showShareOk("Invite revoked.");
    await loadInvites();
    renderGrantEditor();
  } catch (err) {
    showShareErr(err.message || String(err));
  }
}

async function createInviteFromGrant(grantIndex) {
  if (!sharingFor) return;
  showShareErr("");
  showShareOk("");
  try {
    const scope = parseGrantScope(draftGrants[grantIndex]);
    const r = await fetch(`/api/recorders/${encodeURIComponent(sharingFor.id)}/invites`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(scope),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    draftGrants[grantIndex].lastInviteUrl = data.invite?.url || "";
    showShareOk(
      `Invite created for ${data.invite?.scope || "this grant"} — single-use · expires in 7 days.`,
    );
    await loadInvites();
    renderGrantEditor();
  } catch (err) {
    showShareErr(err.message || String(err));
  }
}

function renderGrantEditor() {
  shareGrants.innerHTML = "";
  const audienceLabels = {
    public: "public",
    logged_in: "all logged-in users",
    users: "certain emails",
    invite: "invite link (single-use)",
  };
  draftGrants.forEach((g, i) => {
    const box = document.createElement("div");
    box.className = "callout";
    box.style.marginBottom = "10px";
    const audienceOpts = ["public", "logged_in", "users", "invite"]
      .map((a) => `<option value="${a}"${g.audience === a ? " selected" : ""}>${audienceLabels[a]}</option>`)
      .join("");
    let extraHtml = "";
    if (g.audience === "users") {
      extraHtml = `<label class="field">Emails (comma-separated)
        <input data-field="emails" data-i="${i}" value="${escapeHtml(g.emails)}" placeholder="friend@example.com" autocomplete="off" />
      </label>
      <p class="hint">Access applies when they sign in with that Google address. They don’t need an account yet.</p>`;
    } else if (g.audience === "invite") {
      const pending = cachedInvites.filter((inv) => inv.pending);
      const listHtml = pending.length
        ? `<ul class="list" style="margin:8px 0">${pending
            .map(
              (inv) => `<li>
            <div class="meta"><strong>${escapeHtml(inv.scope)}</strong>
              <span>expires ${escapeHtml(new Date(inv.expiresAt).toLocaleString())}</span></div>
            <div class="row">
              <button class="btn" type="button" data-copy-inv="${escapeHtml(inv.url)}">Copy</button>
              <button class="btn danger" type="button" data-revoke-inv="${escapeHtml(inv.token)}">Revoke</button>
            </div>
          </li>`,
            )
            .join("")}</ul>`
        : `<p class="hint">No pending invites yet.</p>`;
      const createdHtml = g.lastInviteUrl
        ? `<label class="field">New link
            <input readonly value="${escapeHtml(g.lastInviteUrl)}" style="font-family:monospace;font-size:0.85rem" />
          </label>
          <button class="btn" type="button" data-copy-inv="${escapeHtml(g.lastInviteUrl)}">Copy link</button>`
        : "";
      extraHtml = `
        <p class="hint">Creates a single-use link for the systems/talkgroups above (blank = whole instance).
          Claimant signs in; the link burns; they get that access. Expires in 7 days if unused. Not saved with “Save sharing” — click Create below.</p>
        <div class="row" style="margin-bottom:8px">
          <button class="btn primary" type="button" data-create-inv="${i}">Create invite link</button>
        </div>
        ${createdHtml}
        ${listHtml}`;
    }
    box.innerHTML = `
      <label class="field">Audience
        <select data-field="audience" data-i="${i}">${audienceOpts}</select>
      </label>
      <label class="field">Systems (comma-separated short names; leave systems + talkgroups blank for the whole instance)
        <input data-field="systems" data-i="${i}" value="${escapeHtml(g.systems)}" />
      </label>
      <label class="field">Talkgroups (system:number, comma-separated)
        <input data-field="talkgroups" data-i="${i}" value="${escapeHtml(g.talkgroups)}" />
      </label>
      ${extraHtml}
      <button class="btn danger" type="button" data-remove="${i}">Remove grant</button>
    `;
    shareGrants.append(box);
  });

  shareGrants.querySelectorAll("select, input[data-field]").forEach((el) => {
    el.onchange = el.oninput = () => {
      const i = Number(el.dataset.i);
      draftGrants[i][el.dataset.field] = el.value;
      if (el.dataset.field === "audience") renderGrantEditor();
    };
  });
  shareGrants.querySelectorAll("button[data-remove]").forEach((el) => {
    el.onclick = () => {
      draftGrants.splice(Number(el.dataset.remove), 1);
      renderGrantEditor();
    };
  });
  shareGrants.querySelectorAll("button[data-create-inv]").forEach((el) => {
    el.onclick = () => createInviteFromGrant(Number(el.dataset.createInv));
  });
  shareGrants.querySelectorAll("button[data-copy-inv]").forEach((el) => {
    el.onclick = async () => {
      try {
        await navigator.clipboard.writeText(el.dataset.copyInv);
        showShareOk("Invite link copied.");
      } catch {
        showShareErr("Could not copy — select the URL field and copy manually.");
      }
    };
  });
  shareGrants.querySelectorAll("button[data-revoke-inv]").forEach((el) => {
    el.onclick = () => revokeInvite(el.dataset.revokeInv);
  });
}

document.getElementById("addGrantBtn").onclick = () => {
  draftGrants.push({ id: "", audience: "public", systems: "", talkgroups: "", emails: "", lastInviteUrl: "" });
  renderGrantEditor();
};

document.getElementById("saveGrantsBtn").onclick = async () => {
  if (!sharingFor) return;
  showShareErr("");
  try {
    const grants = draftGrants
      .filter((g) => g.audience !== "invite")
      .map((g) => {
      const { systems, talkgroups } = parseGrantScope(g);
      const emails =
        g.audience === "users"
          ? g.emails
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
      return {
        ...(g.id ? { id: g.id } : {}),
        audience: g.audience,
        systems,
        talkgroups,
        emails,
      };
    });
    const r = await fetch(`/api/recorders/${encodeURIComponent(sharingFor.id)}/grants`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ grants }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    showShareOk("Sharing saved.");
    const inviteDrafts = draftGrants.filter((g) => g.audience === "invite");
    draftGrants = (data.grants || []).map((g) => ({
      id: g.id,
      audience: g.audience,
      systems: (g.systems || []).join(", "),
      talkgroups: (g.talkgroups || []).map((t) => `${t.system}:${t.talkgroup}`).join(", "),
      emails: (g.emails || []).join(", "),
      lastInviteUrl: "",
    }));
    draftGrants.push(...inviteDrafts);
    await loadInvites();
    renderGrantEditor();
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

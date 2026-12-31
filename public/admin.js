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
const shareErr = document.getElementById("shareErr");
const shareOk = document.getElementById("shareOk");

let me = { auth: "off", user: null };
let lastBridgeConfig = null;
let shareCatalog = { recorders: [], systems: [], talkgroups: [] };
let sharePublicTree = {};
let shareLoggedInTree = {};
/** @type {Array<{kind:'email'|'invite', email?:string, label:string, tree:object, token?:string, url?:string, expiresAt?:number, recorderId?:string}>} */
let sharePeople = [];
const shareExpanded = new Set();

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
    document.getElementById("addInstanceRow").hidden = true;
    sharePanel.hidden = true;
    hideBridgeConfig();
    return;
  }
  const r = await fetch("/api/recorders", { credentials: "same-origin" });
  if (r.status === 401) {
    render([]);
    emptyEl.hidden = false;
    emptyEl.textContent = "Sign in to see your Trunk Recorder Pro instances.";
    document.getElementById("formPanel").hidden = true;
    document.getElementById("addInstanceRow").hidden = true;
    sharePanel.hidden = true;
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
  const editing = !!editId.value;
  document.getElementById("pullFields").hidden = bridge;
  document.getElementById("bridgeFields").hidden = !bridge;
  document.getElementById("address").required = !bridge;
  // Rotate only makes sense when editing an existing bridge instance.
  document.getElementById("rotateBridgeRow").hidden = !(bridge && editing);
  document.getElementById("bridgeAddHint").hidden = bridge && editing;
  modeHint.textContent = MODE_HINTS[selectedMode()];
}

modeEl.addEventListener("change", syncModeFields);

function showFormPanel() {
  document.getElementById("formPanel").hidden = false;
  document.getElementById("addInstanceRow").hidden = true;
  document.getElementById("formPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function hideFormPanel() {
  clearForm();
  document.getElementById("formPanel").hidden = true;
  document.getElementById("addInstanceRow").hidden = !canManageConnection();
  showErr("");
}

function render(recorders) {
  listEl.innerHTML = "";
  emptyEl.hidden = recorders.length > 0;
  const formOpen = !document.getElementById("formPanel").hidden;
  document.getElementById("addInstanceRow").hidden = !canManageConnection() || formOpen;
  if (!canManageConnection()) document.getElementById("formPanel").hidden = true;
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
    li.append(meta, pill, actions);
    listEl.append(li);
  }
}

// ── cascade sharing ──────────────────────────────────────────────────────────

function emptyTreeState() {
  return { checked: false, whole: false, systems: {} };
}

function cloneTree(tree) {
  return JSON.parse(JSON.stringify(tree));
}

function scopeToTreeState(scope, recorderId) {
  if (!scope) return emptyTreeState();
  const systems = shareCatalog.systems.filter((s) => s.recorder === recorderId).map((s) => s.shortName);
  const tgs = shareCatalog.talkgroups
    .filter((t) => t.recorder === recorderId)
    .map((t) => ({ system: t.system, talkgroup: t.talkgroup }));
  if (!scope.systems?.length && !scope.talkgroups?.length) {
    return { checked: true, whole: true, systems: {} };
  }
  const sysMap = {};
  for (const s of scope.systems || []) sysMap[s] = "all";
  const bySys = new Map();
  for (const t of scope.talkgroups || []) {
    const list = bySys.get(t.system) || [];
    list.push(t.talkgroup);
    bySys.set(t.system, list);
  }
  for (const [sys, nums] of bySys) {
    if (sysMap[sys] === "all") continue;
    const known = tgs.filter((t) => t.system === sys).map((t) => t.talkgroup);
    const uniq = [...new Set(nums)].sort((a, b) => a - b);
    if (known.length && uniq.length >= known.length && known.every((n) => uniq.includes(n))) {
      sysMap[sys] = "all";
    } else {
      sysMap[sys] = uniq;
    }
  }
  void systems;
  return { checked: true, whole: false, systems: sysMap };
}

function scopesToTree(scopes) {
  const tree = {};
  for (const rec of shareCatalog.recorders) {
    tree[rec.id] = scopeToTreeState(scopes?.[rec.id], rec.id);
  }
  return tree;
}

function treeToScopes(tree) {
  const out = {};
  for (const [recorderId, state] of Object.entries(tree || {})) {
    if (!state?.checked) continue;
    if (state.whole) {
      out[recorderId] = { systems: [], talkgroups: [] };
      continue;
    }
    const systems = [];
    const talkgroups = [];
    for (const [sys, sel] of Object.entries(state.systems || {})) {
      if (sel === "all") systems.push(sys);
      else if (Array.isArray(sel)) {
        for (const talkgroup of sel) talkgroups.push({ system: sys, talkgroup });
      }
    }
    if (!systems.length && !talkgroups.length) {
      out[recorderId] = { systems: [], talkgroups: [] };
    } else {
      out[recorderId] = { systems, talkgroups };
    }
  }
  return out;
}

function catalogSystems(recorderId) {
  return shareCatalog.systems.filter((s) => s.recorder === recorderId);
}

function catalogTgs(recorderId, system) {
  return shareCatalog.talkgroups.filter((t) => t.recorder === recorderId && t.system === system);
}

function expandWholeToSystems(state, recorderId) {
  if (!state.whole) return;
  state.whole = false;
  state.systems = {};
  for (const s of catalogSystems(recorderId)) state.systems[s.shortName] = "all";
}

function toggleInstance(tree, recorderId, checked) {
  if (checked) tree[recorderId] = { checked: true, whole: true, systems: {} };
  else tree[recorderId] = emptyTreeState();
}

function toggleSystem(tree, recorderId, sys, checked) {
  const state = tree[recorderId] || emptyTreeState();
  tree[recorderId] = state;
  if (!state.checked) state.checked = true;
  expandWholeToSystems(state, recorderId);
  if (checked) state.systems[sys] = "all";
  else delete state.systems[sys];
  if (!Object.keys(state.systems).length) {
    state.whole = true;
  }
}

function toggleTalkgroup(tree, recorderId, sys, tg, checked) {
  const state = tree[recorderId] || emptyTreeState();
  tree[recorderId] = state;
  if (!state.checked) state.checked = true;
  expandWholeToSystems(state, recorderId);
  let sel = state.systems[sys];
  const known = catalogTgs(recorderId, sys).map((t) => t.talkgroup);
  if (sel === "all" || sel === undefined) {
    sel = known.slice();
  } else {
    sel = [...sel];
  }
  if (checked) {
    if (!sel.includes(tg)) sel.push(tg);
  } else {
    sel = sel.filter((n) => n !== tg);
  }
  sel.sort((a, b) => a - b);
  if (known.length && sel.length >= known.length && known.every((n) => sel.includes(n))) {
    state.systems[sys] = "all";
  } else if (sel.length === 0) {
    delete state.systems[sys];
  } else {
    state.systems[sys] = sel;
  }
  if (!Object.keys(state.systems).length) state.whole = true;
}

function instanceCheckState(state, recorderId) {
  if (!state?.checked) return { checked: false, indeterminate: false };
  if (state.whole) return { checked: true, indeterminate: false };
  const systems = catalogSystems(recorderId);
  if (!systems.length) return { checked: true, indeterminate: false };
  let full = 0;
  let partial = 0;
  for (const s of systems) {
    const sel = state.systems[s.shortName];
    if (sel === "all") full++;
    else if (Array.isArray(sel) && sel.length) partial++;
  }
  if (full === systems.length) return { checked: true, indeterminate: false };
  if (full || partial) return { checked: false, indeterminate: true };
  return { checked: true, indeterminate: false }; // whole-ish empty catalog children
}

function systemCheckState(state, recorderId, sys) {
  if (!state?.checked) return { checked: false, indeterminate: false };
  if (state.whole) return { checked: true, indeterminate: false };
  const sel = state.systems[sys];
  if (sel === "all") return { checked: true, indeterminate: false };
  if (Array.isArray(sel) && sel.length) {
    const known = catalogTgs(recorderId, sys);
    if (known.length && sel.length < known.length) return { checked: false, indeterminate: true };
    return { checked: true, indeterminate: false };
  }
  return { checked: false, indeterminate: false };
}

function tgChecked(state, sys, tg) {
  if (!state?.checked) return false;
  if (state.whole) return true;
  const sel = state.systems[sys];
  if (sel === "all") return true;
  return Array.isArray(sel) && sel.includes(tg);
}

function expandKey(...parts) {
  return parts.join("|");
}

function renderCascadeTree(container, tree, onChange) {
  container.innerHTML = "";
  if (!shareCatalog.recorders.length) {
    container.innerHTML = `<p class="share-muted">No instances you can share yet.</p>`;
    return;
  }
  for (const rec of shareCatalog.recorders) {
    const state = tree[rec.id] || emptyTreeState();
    const recKey = expandKey("rec", rec.id);
    const recOpen = shareExpanded.has(recKey);
    const systems = catalogSystems(rec.id);
    const inst = instanceCheckState(state, rec.id);

    const recNode = document.createElement("div");
    recNode.className = "share-node";
    const row = document.createElement("div");
    row.className = "share-node-row";
    const tog = document.createElement("button");
    tog.type = "button";
    tog.className = "share-toggle";
    tog.textContent = systems.length ? (recOpen ? "▾" : "▸") : "";
    tog.disabled = !systems.length;
    tog.onclick = () => {
      if (shareExpanded.has(recKey)) shareExpanded.delete(recKey);
      else shareExpanded.add(recKey);
      onChange();
    };
    const lab = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = inst.checked;
    cb.indeterminate = inst.indeterminate;
    cb.onchange = () => {
      toggleInstance(tree, rec.id, cb.checked);
      onChange();
    };
    lab.append(cb, document.createTextNode(` ${rec.label || rec.id}`));
    if (!rec.connected) {
      const muted = document.createElement("span");
      muted.className = "share-muted";
      muted.textContent = " · not connected";
      lab.append(muted);
    }
    row.append(tog, lab);
    recNode.append(row);

    if (recOpen && systems.length) {
      const kids = document.createElement("div");
      kids.className = "share-children";
      for (const sys of systems) {
        const sysKey = expandKey("sys", rec.id, sys.shortName);
        const sysOpen = shareExpanded.has(sysKey);
        const tgs = catalogTgs(rec.id, sys.shortName);
        const sState = systemCheckState(state, rec.id, sys.shortName);
        const sysNode = document.createElement("div");
        sysNode.className = "share-node";
        const sRow = document.createElement("div");
        sRow.className = "share-node-row";
        const sTog = document.createElement("button");
        sTog.type = "button";
        sTog.className = "share-toggle";
        sTog.textContent = tgs.length ? (sysOpen ? "▾" : "▸") : "";
        sTog.disabled = !tgs.length;
        sTog.onclick = () => {
          if (shareExpanded.has(sysKey)) shareExpanded.delete(sysKey);
          else shareExpanded.add(sysKey);
          onChange();
        };
        const sLab = document.createElement("label");
        const sCb = document.createElement("input");
        sCb.type = "checkbox";
        sCb.checked = sState.checked;
        sCb.indeterminate = sState.indeterminate;
        sCb.onchange = () => {
          toggleSystem(tree, rec.id, sys.shortName, sCb.checked);
          onChange();
        };
        const sysTitle = sys.name ? `${sys.shortName} — ${sys.name}` : sys.shortName;
        sLab.append(sCb, document.createTextNode(` ${sysTitle}`));
        sRow.append(sTog, sLab);
        sysNode.append(sRow);

        if (sysOpen && tgs.length) {
          const tgKids = document.createElement("div");
          tgKids.className = "share-children";
          for (const tg of tgs) {
            const tgRow = document.createElement("div");
            tgRow.className = "share-node-row";
            const spacer = document.createElement("span");
            spacer.className = "share-toggle";
            spacer.textContent = "";
            const tLab = document.createElement("label");
            const tCb = document.createElement("input");
            tCb.type = "checkbox";
            tCb.checked = tgChecked(state, sys.shortName, tg.talkgroup);
            tCb.onchange = () => {
              toggleTalkgroup(tree, rec.id, sys.shortName, tg.talkgroup, tCb.checked);
              onChange();
            };
            const tag = tg.alphaTag || tg.description || "";
            const title = tag ? `${tg.talkgroup} — ${tag}` : String(tg.talkgroup);
            tLab.append(tCb, document.createTextNode(` ${title}`));
            tgRow.append(spacer, tLab);
            tgKids.append(tgRow);
          }
          sysNode.append(tgKids);
        }
        kids.append(sysNode);
      }
      recNode.append(kids);
    }
    container.append(recNode);
  }
}

function renderSharingUi() {
  renderCascadeTree(document.getElementById("sharePublicTree"), sharePublicTree, renderSharingUi);
  renderCascadeTree(document.getElementById("shareLoggedInTree"), shareLoggedInTree, renderSharingUi);
  renderPeople();
}

function renderPeople() {
  const root = document.getElementById("sharePeople");
  root.innerHTML = "";
  if (!sharePeople.length) {
    root.innerHTML = `<p class="share-muted">No individual people yet.</p>`;
    return;
  }
  sharePeople.forEach((person, index) => {
    const box = document.createElement("div");
    box.className = "share-person";
    const head = document.createElement("div");
    head.className = "share-person-head";

    if (person.kind === "email") {
      head.innerHTML = `
        <label class="field">Email
          <input data-p="email" data-i="${index}" value="${escapeHtml(person.email || "")}" placeholder="friend@example.com" autocomplete="off" />
        </label>
        <label class="field">Note
          <input data-p="label" data-i="${index}" value="${escapeHtml(person.label || "")}" placeholder="Dan Discord" autocomplete="off" />
        </label>`;
    } else {
      head.innerHTML = `
        <label class="field">Note (who is this for?)
          <input data-p="label" data-i="${index}" value="${escapeHtml(person.label || "")}" placeholder="Dan Discord" autocomplete="off" />
        </label>`;
      if (person.url) {
        const link = document.createElement("label");
        link.className = "field";
        link.style.flexBasis = "100%";
        link.innerHTML = `Invite link
          <input readonly value="${escapeHtml(person.url)}" style="font-family:monospace;font-size:0.85rem" />`;
        head.append(link);
        const meta = document.createElement("p");
        meta.className = "hint";
        meta.style.flexBasis = "100%";
        meta.textContent = person.expiresAt
          ? `Expires ${new Date(person.expiresAt).toLocaleString()} · single-use`
          : "Pending invite";
        head.append(meta);
      }
    }

    const actions = document.createElement("div");
    actions.className = "row";
    actions.style.flexBasis = "100%";
    if (person.kind === "invite" && !person.token) {
      const createBtn = document.createElement("button");
      createBtn.className = "btn primary";
      createBtn.type = "button";
      createBtn.textContent = "Create link(s)";
      createBtn.onclick = () => createInviteFromPerson(index);
      actions.append(createBtn);
    }
    if (person.kind === "invite" && person.token) {
      const copyBtn = document.createElement("button");
      copyBtn.className = "btn";
      copyBtn.type = "button";
      copyBtn.textContent = "Copy link";
      copyBtn.onclick = async () => {
        try {
          await navigator.clipboard.writeText(person.url);
          showShareOk("Invite link copied.");
        } catch {
          showShareErr("Could not copy — select the URL and copy manually.");
        }
      };
      const revBtn = document.createElement("button");
      revBtn.className = "btn danger";
      revBtn.type = "button";
      revBtn.textContent = "Revoke";
      revBtn.onclick = () => revokeInvite(person.token, person.recorderId);
      actions.append(copyBtn, revBtn);
    }
    const copyScopeBtn = document.createElement("button");
    copyScopeBtn.className = "btn";
    copyScopeBtn.type = "button";
    copyScopeBtn.textContent = "Copy scope to new…";
    copyScopeBtn.onclick = () => copyPersonScope(index);
    const removeBtn = document.createElement("button");
    removeBtn.className = "btn danger";
    removeBtn.type = "button";
    removeBtn.textContent = "Remove";
    removeBtn.onclick = () => {
      if (person.kind === "invite" && person.token) {
        revokeInvite(person.token, person.recorderId);
        return;
      }
      sharePeople.splice(index, 1);
      renderSharingUi();
    };
    actions.append(copyScopeBtn, removeBtn);
    head.append(actions);
    box.append(head);

    const treeHost = document.createElement("div");
    treeHost.className = "share-tree";
    box.append(treeHost);
    root.append(box);

    head.querySelectorAll("input[data-p]").forEach((el) => {
      el.oninput = () => {
        sharePeople[Number(el.dataset.i)][el.dataset.p] = el.value;
      };
    });

    renderCascadeTree(treeHost, person.tree, renderSharingUi);
  });
}

function copyPersonScope(index) {
  openShareComposer({
    mode: "copy",
    copyFrom: index,
    title: "Copy scope to…",
    hint: "Choose email or invite, then enter one or more values (comma-separated).",
    showKind: true,
    fieldLabel: "Emails or notes",
    placeholder: "friend@example.com  or  Dan Discord",
    defaultValue: sharePeople[index]?.label || "",
    okLabel: "Copy",
  });
}

async function createInviteFromPerson(index) {
  showShareErr("");
  const person = sharePeople[index];
  if (!person.label.trim()) {
    showShareErr("Add a short note so you know who this invite is for");
    return;
  }
  const scopes = treeToScopes(person.tree);
  const recorderIds = Object.keys(scopes);
  if (!recorderIds.length) {
    showShareErr("Select at least one instance / system / talkgroup for the invite");
    return;
  }
  try {
    const created = [];
    for (const recorderId of recorderIds) {
      const scope = scopes[recorderId];
      const r = await fetch(`/api/recorders/${encodeURIComponent(recorderId)}/invites`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: person.label.trim(), ...scope }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || r.statusText);
      created.push(data.invite);
    }
    // Replace draft with one pending row per created invite (each is per-recorder).
    sharePeople.splice(index, 1);
    for (const inv of created) {
      sharePeople.push({
        kind: "invite",
        label: inv.label || person.label,
        token: inv.token,
        url: inv.url,
        expiresAt: inv.expiresAt,
        recorderId: inv.recorderId,
        tree: scopesToTree({ [inv.recorderId]: { systems: inv.systems, talkgroups: inv.talkgroups } }),
      });
    }
    showShareOk(
      created.length === 1
        ? `Invite ready for “${created[0].label || "link"}” — single-use · ${created[0].scope}`
        : `Created ${created.length} invite links (one per instance).`,
    );
    renderSharingUi();
  } catch (err) {
    showShareErr(err.message || String(err));
  }
}

async function revokeInvite(token, recorderId) {
  showShareErr("");
  try {
    const r = await fetch(
      `/api/recorders/${encodeURIComponent(recorderId)}/invites/${encodeURIComponent(token)}`,
      { method: "DELETE", credentials: "same-origin" },
    );
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    sharePeople = sharePeople.filter((p) => !(p.kind === "invite" && p.token === token));
    showShareOk("Invite revoked.");
    renderSharingUi();
  } catch (err) {
    showShareErr(err.message || String(err));
  }
}

async function loadSharing() {
  const [cr, sr] = await Promise.all([
    fetch("/api/admin/catalog", { credentials: "same-origin" }),
    fetch("/api/sharing", { credentials: "same-origin" }),
  ]);
  if (cr.status === 401 || sr.status === 401) {
    sharePanel.hidden = true;
    return;
  }
  const catalog = await cr.json();
  const sharing = await sr.json();
  if (!cr.ok) throw new Error(catalog.error || cr.statusText);
  if (!sr.ok) throw new Error(sharing.error || sr.statusText);

  shareCatalog = {
    recorders: (catalog.recorders || []).map((r) => ({
      id: r.id,
      label: r.label || r.id,
      connected: !!r.connected,
    })),
    systems: catalog.systems || [],
    talkgroups: catalog.talkgroups || [],
  };

  // Prefer labels from sharing.recorders when catalog label missing.
  for (const r of sharing.recorders || []) {
    const hit = shareCatalog.recorders.find((x) => x.id === r.id);
    if (hit && r.label) hit.label = r.label;
    if (!hit) {
      shareCatalog.recorders.push({ id: r.id, label: r.label || r.id, connected: false });
    }
  }
  shareCatalog.recorders.sort((a, b) => (a.label || a.id).localeCompare(b.label || b.id));

  sharePublicTree = scopesToTree(sharing.public || {});
  shareLoggedInTree = scopesToTree(sharing.loggedIn || {});
  sharePeople = (sharing.people || []).map((p) => ({
    kind: "email",
    email: p.email,
    label: p.label || "",
    tree: scopesToTree(p.scopes || {}),
  }));
  for (const inv of sharing.invites || []) {
    if (!inv.pending) continue;
    sharePeople.push({
      kind: "invite",
      label: inv.label || "",
      token: inv.token,
      url: inv.url,
      expiresAt: inv.expiresAt,
      recorderId: inv.recorderId,
      tree: scopesToTree({
        [inv.recorderId]: { systems: inv.systems || [], talkgroups: inv.talkgroups || [] },
      }),
    });
  }

  sharePanel.hidden = shareCatalog.recorders.length === 0;
  document.getElementById("shareNavLink").hidden = sharePanel.hidden;
  renderSharingUi();
}

/** Inline composer card — replaces browser prompt() for add/copy. */
let shareComposerState = null;

function hideShareComposer() {
  shareComposerState = null;
  document.getElementById("shareComposer").hidden = true;
}

function openShareComposer(opts) {
  shareComposerState = opts;
  const card = document.getElementById("shareComposer");
  document.getElementById("shareComposerTitle").textContent = opts.title;
  document.getElementById("shareComposerHint").textContent = opts.hint || "";
  document.getElementById("shareComposerKindRow").hidden = !opts.showKind;
  document.getElementById("shareComposerFieldName").textContent = opts.fieldLabel;
  const input = document.getElementById("shareComposerInput");
  input.placeholder = opts.placeholder || "";
  input.value = opts.defaultValue || "";
  document.getElementById("shareComposerOk").textContent = opts.okLabel || "Add";
  if (opts.showKind) {
    const kind = opts.defaultKind || "email";
    for (const el of document.querySelectorAll('input[name="shareComposerKind"]')) {
      el.checked = el.value === kind;
    }
  }
  card.hidden = false;
  card.scrollIntoView({ behavior: "smooth", block: "nearest" });
  input.focus();
  input.select();
}

function selectedComposerKind() {
  const el = document.querySelector('input[name="shareComposerKind"]:checked');
  return el ? el.value : "email";
}

function applyShareComposer() {
  if (!shareComposerState) return;
  const raw = document.getElementById("shareComposerInput").value;
  const list = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const mode = shareComposerState.mode;
  const empty = scopesToTree({});

  if (mode === "email") {
    if (!list.length) {
      showShareErr("Enter at least one email");
      return;
    }
    for (const email of list) {
      sharePeople.push({ kind: "email", email, label: "", tree: cloneTree(empty) });
    }
  } else if (mode === "invite") {
    const notes = list.length ? list : [""];
    for (const label of notes) {
      sharePeople.push({ kind: "invite", label, tree: cloneTree(empty) });
    }
  } else if (mode === "copy") {
    const src = sharePeople[shareComposerState.copyFrom];
    if (!src) {
      showShareErr("Source person not found");
      return;
    }
    const kind = selectedComposerKind();
    if (kind === "email") {
      if (!list.length) {
        showShareErr("Enter at least one email");
        return;
      }
      for (const email of list) {
        sharePeople.push({ kind: "email", email, label: "", tree: cloneTree(src.tree) });
      }
    } else {
      const notes = list.length ? list : [src.label || ""];
      for (const label of notes) {
        sharePeople.push({ kind: "invite", label, tree: cloneTree(src.tree) });
      }
    }
  }
  hideShareComposer();
  showShareErr("");
  renderSharingUi();
}

document.getElementById("addEmailBtn").onclick = () => {
  openShareComposer({
    mode: "email",
    title: "Add email",
    hint: "One or more addresses, comma-separated. Each gets its own access tree below.",
    showKind: false,
    fieldLabel: "Email(s)",
    placeholder: "friend@example.com, other@example.com",
    okLabel: "Add",
  });
};

document.getElementById("addInviteBtn").onclick = () => {
  openShareComposer({
    mode: "invite",
    title: "Add invite link",
    hint: "Short notes so you can tell unused links apart (comma-separated for several).",
    showKind: false,
    fieldLabel: "Note(s)",
    placeholder: "Dan Discord, Sarah SMS",
    okLabel: "Add",
  });
};

document.getElementById("shareComposerOk").onclick = () => applyShareComposer();
document.getElementById("shareComposerCancel").onclick = () => hideShareComposer();
document.getElementById("shareComposerInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    applyShareComposer();
  }
  if (e.key === "Escape") hideShareComposer();
});

document.getElementById("saveSharingBtn").onclick = async () => {
  showShareErr("");
  try {
    const people = [];
    for (const p of sharePeople) {
      if (p.kind !== "email") continue;
      const email = (p.email || "").trim().toLowerCase();
      if (!email) throw new Error("each email person needs an address");
      people.push({
        email,
        label: (p.label || "").trim(),
        scopes: treeToScopes(p.tree),
      });
    }
    const r = await fetch("/api/sharing", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        public: treeToScopes(sharePublicTree),
        loggedIn: treeToScopes(shareLoggedInTree),
        people,
      }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    showShareOk("Sharing saved.");
    await loadSharing();
  } catch (err) {
    showShareErr(err.message || String(err));
  }
};

function startEdit(rec) {
  editId.value = rec.id;
  formTitle.textContent = `Edit “${rec.label}”`;
  saveBtn.textContent = "Save changes";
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
  showFormPanel();
}

function clearForm() {
  editId.value = "";
  formTitle.textContent = "Add Trunk Recorder Pro";
  saveBtn.textContent = "Add instance";
  form.reset();
  modeEl.value = "pull";
  document.getElementById("rotateBridgeToken").checked = false;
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

document.getElementById("showAddBtn").onclick = () => {
  clearForm();
  showErr("");
  showFormPanel();
};

cancelBtn.onclick = () => hideFormPanel();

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
    await loadSharing().catch(() => {});
    if (data.bridge?.config) {
      hideFormPanel();
      showBridgeConfig(data.bridge.config, label);
      showOk(
        editing
          ? "Saved as Bridge. Use Download bridge.json in the blue panel (or the button on the instance row)."
          : "Added as Bridge. Use Download bridge.json in the blue panel — put that file on the TRP machine.",
      );
    } else {
      hideBridgeConfig();
      hideFormPanel();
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
  await load();
  await loadSharing().catch(() => {});
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

syncModeFields();
document.getElementById("shareNavLink").hidden = true;
await loadMe();
await load();
await loadSharing().catch((err) => showShareErr(err.message || String(err)));
setInterval(() => load().catch(() => {}), 5000);

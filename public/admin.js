const listEl = document.getElementById("list");
const emptyEl = document.getElementById("empty");
const form = document.getElementById("form");
const errEl = document.getElementById("err");
const okEl = document.getElementById("ok");
const editId = document.getElementById("editId");
const formTitle = document.getElementById("formTitle");
const saveBtn = document.getElementById("saveBtn");
const cancelBtn = document.getElementById("cancelBtn");
const idField = document.getElementById("idField");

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

async function load() {
  const r = await fetch("/api/recorders");
  const data = await r.json();
  render(data.recorders || []);
}

function render(recorders) {
  listEl.innerHTML = "";
  emptyEl.hidden = recorders.length > 0;
  for (const rec of recorders) {
    const li = document.createElement("li");
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.innerHTML = `<strong>${escapeHtml(rec.label)}</strong><span>${escapeHtml(rec.id)} · ${escapeHtml(rec.url)}</span>`;
    const pill = document.createElement("span");
    pill.className = `pill ${rec.connected ? "ok" : "bad"}`;
    pill.textContent = rec.connected ? `connected${rec.version ? " · " + rec.version : ""}` : "not connected";
    const actions = document.createElement("div");
    actions.className = "row";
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
    li.append(meta, pill, actions);
    listEl.append(li);
  }
}

function startEdit(rec) {
  editId.value = rec.id;
  formTitle.textContent = `Edit “${rec.label}”`;
  saveBtn.textContent = "Save changes";
  cancelBtn.hidden = false;
  idField.hidden = true;
  document.getElementById("label").value = rec.label;
  document.getElementById("id").value = rec.id;
  document.getElementById("address").value = rec.url.replace(/^ws/, "http").replace(/\/api\/ws$/, "");
  document.getElementById("token").value = "";
  document.getElementById("tokenHint").textContent =
    rec.hasToken
      ? "A token is already saved. Leave blank to keep it, or paste a new trp_… secret to replace it."
      : "Paste a View/listen token if the recorder requires sign-in. Leave blank if not.";
  showErr("");
}

function clearForm() {
  editId.value = "";
  formTitle.textContent = "Add a recorder";
  saveBtn.textContent = "Add recorder";
  cancelBtn.hidden = true;
  idField.hidden = false;
  form.reset();
  document.getElementById("tokenHint").textContent =
    "Paste a View/listen token. Leave blank if the recorder does not require sign-in. When editing, leave blank to keep the existing token.";
}

cancelBtn.onclick = () => {
  clearForm();
  showErr("");
};

form.onsubmit = async (e) => {
  e.preventDefault();
  showErr("");
  const editing = editId.value;
  const body = {
    label: document.getElementById("label").value.trim(),
    address: document.getElementById("address").value.trim(),
    token: document.getElementById("token").value.trim(),
  };
  if (!editing) {
    const id = document.getElementById("id").value.trim();
    if (id) body.id = id;
  } else {
    body.keepToken = !body.token;
  }
  try {
    const r = await fetch(editing ? `/api/recorders/${encodeURIComponent(editing)}` : "/api/recorders", {
      method: editing ? "PUT" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || r.statusText);
    clearForm();
    showOk(editing ? "Saved." : "Added — watch for “connected” above.");
    await load();
  } catch (err) {
    showErr(err.message || String(err));
  }
};

async function remove(id) {
  if (!confirm(`Remove recorder “${id}”? Listeners will lose its talkgroups.`)) return;
  const r = await fetch(`/api/recorders/${encodeURIComponent(id)}`, { method: "DELETE" });
  const data = await r.json();
  if (!r.ok) {
    showErr(data.error || r.statusText);
    return;
  }
  showOk("Removed.");
  await load();
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

load().catch((e) => showErr(e.message));
setInterval(() => load().catch(() => {}), 5000);

# Live Console Hub

One place that **pulls live audio and talkgroup lists** from one or more
[Trunk Recorder Pro](https://github.com/robotastic/trunk-recorder-pro) installs, and lets people
**listen in a browser**. Many listeners share one connection per recorder (less load than each
browser talking to TRP itself).

This is a separate product from the [Live Console](https://github.com/aaknitt/trunk-liveconsole)
TRP interface, but the **Listen UI is that same codebase**: this hub depends on
`trunk-liveconsole` and supplies a `HubHost` (multi-recorder WebSocket, interest/listen filters,
Admin link, **Active cards only**). With `auth: "off"` (default) anyone on the network can listen
and administer; with `auth: "oidc"` the hub applies per-instance sharing rules (below).

---

## Quick start

```bash
# Checkout Live Console beside the hub (shared UI package)
git clone https://github.com/aaknitt/trunk-liveconsole.git
git clone https://github.com/aaknitt/trunk-liveconsole-hub.git
cd trunk-liveconsole-hub
npm ci   # links file:../trunk-liveconsole
npm run dev
```

### Production host (Hetzner)

Repos live as git clones under `~/src/` (not zip copies). After you push to GitHub:

```bash
~/src/trunk-liveconsole-hub/deploy.sh
```

That pulls both repos, installs, builds, and restarts the hub (systemd if passwordless sudo works, else nohup with `.env` loaded). Keep `config.json`, `data/` (SQLite), and `.env` on the server only — they are gitignored. `npm install` needs a C toolchain for `better-sqlite3` (build-essential / Xcode CLT).

Open:

| Page | URL |
|---|---|
| **Listen** (pick talkgroups, play audio) | http://127.0.0.1:9090/ |
| **Admin** (add / edit recorders) | http://127.0.0.1:9090/admin |

On first run the hub creates `config.json` if it’s missing. Prefer the Admin page over editing
JSON by hand.

Default `auth` is **`"off"`**: anyone who can reach the hub can listen and change recorders.
Use a Tailnet or LAN you trust. Set `auth` to `"oidc"` for Google / GitHub / any OIDC provider
and per-instance sharing (see [Sharing model](#sharing-model)).

---

## If you run a Trunk Recorder Pro (feed the hub)

Two connection modes (Admin → Add recorder):

| Mode | When to use | Who dials |
|---|---|---|
| **Pull** (default) | Same LAN, Tailscale, or a public/tunnel URL | Hub → TRP |
| **Bridge** | TRP behind NAT; no inbound ports | Agent on TRP → hub `/bridge` |

You do **not** install a TRP plugin for either mode.

### Pull mode

1. Hub must reach the recorder’s HTTP/WebSocket port.
2. TRP **Setup → Access**: bind for other devices if needed; optional **View** token (`trp_…`).
3. Paste the dashboard URL (`http://192.168.1.50:8080`, Tailscale IP, etc.) into Admin.

### Bridge mode (outbound agent)

1. Admin → **Bridge** → save → copy the generated `bridge.json`.
2. On the TRP machine: leave TRP on `127.0.0.1`, put a View token in `bridge.json` if signing-in is on.
3. Run the agent from [`bridge/`](bridge/README.md) (`npm ci && npm run build && node dist/index.js bridge.json`).
4. Admin shows **connected** when the agent is up. No Cloudflare Tunnel or Tailscale required for that feed.

### What does *not* matter for the hub

- Installing Live Console as a TRP interface (optional; separate from the hub).
- Browser “allowed origins” for the hub’s own connection (the hub is not a browser tab).
- Sharing to the public Trunk Recorder directory (unrelated).

### Checklist

- [ ] Pull: hub can open the recorder’s port · Bridge: agent running with matching token  
- [ ] Token / `trpToken` set if TRP signing-in is on  
- [ ] Admin shows **connected** and a TRP version  
- [ ] Listen page lists that recorder’s systems and talkgroups  

---

## If you only want to listen (client)

The Listen page is a **card console** like [Live Console](https://github.com/aaknitt/trunk-liveconsole):
add cards, pick one talkgroup or a scan list, volume/pan, hold/skip on scan cards.

1. Open the hub’s home page (ask the person who runs the hub for the link).
2. Wait until the status pill says **Hub connected**.
3. **Add card** — choose mode (one talkgroup / scan / priority). A **one-talkgroup** card is tied to
   one recorder; **scan / priority** cards can mix talkgroups from several recorders (switch
   **Browse recorder** in the editor to add from another).
4. Turn **Audio on** on a card; click **Start audio** once when the banner asks (browser rule).
5. Optional: **Layouts ▾** for compact cards, **Active cards only** (default on — only Audio-on
   cards get live/history/patches), and saved layouts.

Closing the tab stops your listen; other listeners are unaffected. The hub still uses a **single**
upstream listen per recorder for everyone.

With `auth: "off"`, if you can open the page you can listen (and if you can open Admin, you can
change recorders). With OIDC on, Admin lists **nothing** until you sign in, then only **your**
instances (hub admins see all). Anonymous listeners only see **public** grants; signed-in users
get public + all-logged-in + any named grants for them. Cards and saved layouts stay **private
per user**.

---

## Sharing model

Each TRP instance the hub pulls has an **owner** (the user who added it when auth is on). Only that
owner can change sharing for that instance — hub admins manage connections, not other people's
share rules.

**Audience tiers** (grants stack; effective access is the union). Admin Sharing is **one row per
person or pending invite** (plus optional public / all-logged-in rows):

1. **Public** — anonymous visitors  
2. **All logged-in users** — any authenticated hub user  
3. **Email** — one address per row (no hub user directory); optional short note (“Dan Discord”).
   Access applies when they sign in with that Google address.  
4. **Invite link** — single-use URL for Discord/SMS when you don’t know their email yet. Give the
   row a note so you can tell unused links apart; after claim the row becomes an email grant and
   keeps the note. Scope is systems/talkgroups on that row (blank = whole instance). Unused links
   expire after 7 days; owners can revoke pending ones. Use **Copy scope to new…** to clone an
   allowlist onto more emails or invites.

Each grant is an **allowlist** of systems and/or talkgroups (empty systems + empty talkgroups =
the whole recorder). Default for a newly added instance: one **public** full-recorder grant.

Same ACL covers live audio, history, and replay. If allowed talkgroup A is patched to B, **B
becomes available** under that grant. Upstream TRP still uses one hub credential per recorder;
end-user ACLs are enforced only on the hub (catalog + interest/listen).

Durable state (recorders, users, ownership, grants, private presets, sessions) lives in
`data/hub.sqlite` (overridable with `HUB_STORE`). On first start the hub migrates legacy
`config.json` recorders and `data/hub-store.json` into SQLite automatically. OIDC client secrets
stay in `.env` — not the database.

---

## Admin page

**Admin** → add, edit, or remove Trunk Recorder Pro instances, and (as instance owner) edit sharing
grants. Connection changes are written to SQLite; the hub reconnects without a restart.

| Field | What to enter |
|---|---|
| Name | Friendly label (`Home`). The hub assigns a unique id from this (not user-chosen) |
| Connection | **Pull** or **Bridge** |
| Recorder address | Pull only: dashboard URL (`http://host:8080`) |
| Access token | Pull only: `trp_…` if TRP signing-in is on |
| Bridge JSON | Bridge only: shown after save — run with [`bridge/`](bridge/README.md) |

---

## Config file (server settings only)

[`config.example.json`](config.example.json) shows the shape. Recorders are **not** stored here
anymore — use Admin (SQLite). Useful fields:

| Field | Meaning |
|---|---|
| `listen.host` / `listen.port` | Where the hub’s web UI and WebSocket listen (default `0.0.0.0:9090`) |
| `auth` | `"off"` (default) or `"oidc"` |
| `oidc` | Non-secret OIDC settings (`issuer`, `redirectUri`). Prefer `GOOGLE_OIDC_*` / `OIDC_REDIRECT_URI` in `.env` for secrets |
| `admins` | Emails that become hub admins on first login (or `HUB_ADMINS` in `.env`) |

`HUB_CONFIG` can point at another config path (default `config.json`). `HUB_STORE` points at the
SQLite file (default `data/hub.sqlite`). Prefer Admin for day-to-day TRP connections.

---

## Develop

The listen UI comes from the sibling [`trunk-liveconsole`](https://github.com/aaknitt/trunk-liveconsole)
package (`HubHost` in `web/src/hosts/hub.ts`, boot in `web/src/main.tsx`). Keep that repo checked
out next to this one so `file:../trunk-liveconsole` resolves.

```bash
npm test            # hub unit tests (server)
npm run build:web   # shared console + HubHost → public/
npm run dev         # hub server (serves public/)
npm run dev:web     # Vite on :5173, proxies API/WS to :9090
npm run build && npm start
```

API sketch: `GET /health`, `GET /catalog`, `GET|POST /api/recorders`,  
`PUT|DELETE /api/recorders/:id`, `WS /ws` (`listen`, `interest`, live/history/patches, PCM).

---

## Roadmap (later)

- Named groups (share the same scope to many people at once)  
- Shareable card layouts  
- Map / distance-ordered talkgroup pickers  
- Reverse-proxy auth as an alternative to OIDC  
- Optional Cloudflare Tunnel provisioning from Admin  

## License

GPL-3.0-or-later.

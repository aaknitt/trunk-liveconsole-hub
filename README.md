# Live Console Hub for Trunk Recorder Pro

A central hosted interface that pulls **live audio and talkgroup lists** from one or more
[Trunk Recorder Pro](https://github.com/robotastic/trunk-recorder-pro) instances, and lets people
listen live in a browser to multiple talkgroups at the same time (simultaneous rather than
sequential listening). The hub fans out to connected listeners so each TRP instance only needs to
send audio up once.

A live implementation is running at https://trpconsole.radioetcetera.dev — you can host your own
if you’d like.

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

### Updating

Assuming the repos live as git clones under `~/src/`:

```bash
~/src/trunk-liveconsole-hub/deploy.sh
```

That pulls both repos, installs, builds, and restarts the hub (systemd if passwordless sudo works, else nohup with `.env` loaded). Keep `config.json`, `data/` (SQLite), and `.env` on the server only — they are gitignored. `npm install` needs a C toolchain for `better-sqlite3` (build-essential / Xcode CLT).

Open:

| Page | URL |
|---|---|
| **Listen** (pick talkgroups, play audio) | http://127.0.0.1:9090/ |
| **Admin** (add / edit recorders) | http://127.0.0.1:9090/admin |
| **Setup** (Pull vs Bridge guide) | http://127.0.0.1:9090/docs |

On first run the hub creates `config.json` if it’s missing. Prefer the Admin page over editing
JSON by hand.

Default `auth` is **`"off"`**: anyone who can reach the hub can listen and change recorders.
Use a Tailnet or LAN you trust. Set `auth` to `"oidc"` for Google / GitHub / any OIDC provider
and per-instance sharing (see [Sharing model](#sharing-model)).

---

## If you run a Trunk Recorder Pro (feed the hub)

Two connection modes (Admin → Add instance). **No TRP plugin** for either.

| Mode | When to use | Who dials |
|---|---|---|
| **Pull** | Hub can reach TRP (LAN, Tailscale, public URL, tunnel) | Hub → TRP |
| **Bridge** | TRP behind NAT; no inbound ports on the radio network | Companion on TRP PC → hub `/bridge` |

**Full guide** (pros/cons, requirements, step-by-step including companion binaries and
troubleshooting): **[docs/connecting.md](docs/connecting.md)** — same page on a running hub at
**`/docs`**.

Quick orientation:

- **Pull** — paste TRP’s dashboard URL (+ View token if Sign-in is on). Hub must be able to reach that port.
- **Bridge** — Admin → Bridge → save → download `bridge.json` → run the bridge companion next to TRP
  (Node from [`bridge/`](bridge/README.md), or a [release binary](https://github.com/aaknitt/trunk-liveconsole-hub/releases?q=bridge-v)). TRP can stay on localhost.

---

## If you only want to listen (client)

The Listen page is a **card console** like [Live Console](https://github.com/aaknitt/trunk-liveconsole):
add cards, pick one talkgroup or a scan list, volume/pan, hold/skip on scan cards.

1. Open the hub’s home page (ask the person who runs the hub for the link).
2. Wait until the status pill says **Hub connected**.
3. **Add card** — choose mode (one talkgroup / scan / priority). A **one-talkgroup** card is tied to
   one recorder; **scan / priority** cards can mix talkgroups from several recorders (switch
   **Browse recorder** in the editor to add from another).
4. Turn **Audio on** on a card. If the browser needs a gesture first, use **Resume audio** on the
   banner (or click the page / toggle audio again).
5. Optional: **Layouts ▾** for compact cards, **Active cards only** (default on — only Audio-on
   cards get live on-air metadata; uncheck to watch idle cards too), JSON export/import, and saved
   layouts.

Closing the tab stops your listen; other listeners are unaffected. The hub still uses a **single**
upstream listen per recorder for everyone.

With `auth: "off"`, if you can open the page you can listen (and if you can open Admin, you can
change recorders). With OIDC on, Admin lists **nothing** until you sign in, then only **your**
instances (hub admins see all). Anonymous listeners only see **public** grants; signed-in users
get public + all-logged-in + any named grants for them. Cards and saved layouts stay **private
per user**.

---

## Sharing model

Each TRP instance has an **owner** (the user who added it when auth is on). Only that owner can
change sharing for that instance (hub admins manage connections; they don’t edit someone else’s
share rules).

**Audience tiers** (grants **stack as a union**). Admin **Sharing** is one page with three
sections; each section edits a cascade tree of **instance → system → talkgroup** checkboxes:

1. **Public** — everyone (anonymous **and** signed-in). Do not re-check the same items under
   Logged-in.  
2. **All logged-in users** — extras only signed-in users should see.  
3. **Individual access** — emails and pending invite links (short note like “Dan Discord”).
   Access applies when they sign in; invites are single-use (7 days), then become an email grant
   and keep the note. **Copy scope to new…** clones a person’s tree onto more emails/invites.

Effective access = Public ∪ Logged-in (if signed in) ∪ that person’s grants. Checking an instance
alone shares the whole recorder; expand to narrow systems or talkgroups. Default for a newly added
instance: one **public** full-recorder grant.

Same ACL covers live audio, history, and replay. If allowed talkgroup A is patched to B, **B
becomes available** under that grant. Upstream TRP still uses one hub credential per recorder;
end-user ACLs are enforced only on the hub (catalog + interest/listen).

Durable state (recorders, users, ownership, grants, private presets, sessions) lives in
`data/hub.sqlite` (overridable with `HUB_STORE`). OIDC client secrets
stay in `.env` — not the database.

---

## Admin page

**Admin** → add, edit, or remove Trunk Recorder Pro instances. The **Sharing** section (nav link)
edits Public / Logged-in / Individuals cascade trees for instances you own. Connection changes are
written to SQLite; the hub reconnects without a restart.

| Field | What to enter |
|---|---|
| Name | Friendly label (`Home`). The hub assigns a unique id from this (not user-chosen) |
| Connection | **Pull** or **Bridge** |
| Recorder address | Pull only: dashboard URL (`http://host:8080`) |
| Access token | Pull only: `trp_…` if TRP signing-in is on |
| Bridge JSON | Bridge only: shown after save — see [Connecting](docs/connecting.md) / `/docs` |

---

## Config file (server settings only)

[`config.example.json`](config.example.json) shows the shape. Recorders are stored in SQLite via
Admin, not in this file. Useful fields:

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

## Potential Roadmap (TBD)

- Named groups (share the same scope to many people at once)  
- Easier layout sharing (JSON export/import already works; e.g. shareable links)
- Map / distance-ordered talkgroup pickers  
- Reverse-proxy auth as an alternative to OIDC  
- Optional Cloudflare Tunnel provisioning from Admin  

## License

GPL-3.0-or-later.

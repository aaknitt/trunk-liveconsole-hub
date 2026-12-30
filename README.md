# Live Console Hub

One place that **pulls live audio and talkgroup lists** from one or more
[Trunk Recorder Pro](https://github.com/robotastic/trunk-recorder-pro) installs, and lets people
**listen in a browser**. Many listeners share one connection per recorder (less load than each
browser talking to TRP itself).

This is a separate product from the [Live Console](https://github.com/aaknitt/trunk-liveconsole)
interface. Right now it has its own simple Listen and Admin pages (single-user, no login).

---

## Quick start

```bash
git clone https://github.com/aaknitt/trunk-liveconsole-hub.git
cd trunk-liveconsole-hub
npm ci
npm run dev
```

Open:

| Page | URL |
|---|---|
| **Listen** (pick talkgroups, play audio) | http://127.0.0.1:9090/ |
| **Admin** (add / edit recorders) | http://127.0.0.1:9090/admin |

On first run the hub creates `config.json` if it’s missing. Prefer the Admin page over editing
JSON by hand.

`auth` is **off**: anyone who can reach the hub can listen and change recorders. Use a Tailnet or
LAN you trust. Google / GitHub / OIDC come later.

---

## If you run a Trunk Recorder Pro (feed the hub)

The hub **connects out** to your recorder. You do not install a plugin for this.

### What to prepare on TRP

1. **Reachability** — The machine running the hub must open a WebSocket to the recorder  
   (same LAN, Tailscale IP, or a hostname). In TRP, bind the server so it’s reachable from that
   machine (not only `localhost`, unless the hub runs on the same computer).

2. **Signing in**
   - **Off:** leave the hub’s token field empty.
   - **On:** in TRP **Setup → Access**, create a user with the **View** role (listen-only),  
     **New token**, and copy the secret while it’s shown (`trp_` followed by hex). Paste that into
     the hub Admin form. A listen token is enough; the hub does not need Admin/control.

3. **Address to copy** — Use the same URL you open in a browser for the TRP dashboard, for example:
   - `http://192.168.1.50:8080`
   - `http://100.x.x.x:8080` (Tailscale)
   - `https://radio.your-tailnet.ts.net`  

   Paste that into **Recorder address** on the Admin page. The hub converts it to  
   `ws://…/api/ws` or `wss://…/api/ws` for you. You do **not** need to type `/api/ws` yourself.

4. **Name** — A short label such as `Home` or `Cabin`. The hub also keeps an **id** (from the name
   unless you set one). The id must be unique **on this hub**; it’s how listen selections refer to
   that recorder.

### What does *not* matter for the hub

- Installing Live Console as a TRP interface (optional; separate from the hub).
- Browser “allowed origins” for the hub’s own connection (the hub is not a browser tab).
- Sharing to the public Trunk Recorder directory (unrelated).

### Checklist

- [ ] Hub host can ping / open the recorder’s HTTP port  
- [ ] Token pasted if signing in is on; blank if not  
- [ ] Admin shows **connected** and a TRP version after a few seconds  
- [ ] Listen page lists that recorder’s systems and talkgroups  

---

## If you only want to listen (client)

The Listen page is a **card console** like [Live Console](https://github.com/aaknitt/trunk-liveconsole):
add cards, pick one talkgroup or a scan list, volume/pan, hold/skip on scan cards.

1. Open the hub’s home page (ask the person who runs the hub for the link).
2. Wait until the status pill says **Hub connected**.
3. **Add card** — choose a **recorder**, then mode (one talkgroup / scan / priority), then talkgroups
   from that recorder only. One card = one recorder; use several cards for several recorders.
4. Turn **Audio on** on a card; click **Start audio** once when the banner asks (browser rule).
5. Optional: **Layouts ▾** for compact cards and saved layouts.

Closing the tab stops your listen; other listeners are unaffected. The hub still uses a **single**
upstream listen per recorder for everyone.

There is no account yet — if you can open the page, you can listen (and if you can open Admin, you
can change recorders).

---

## Admin page (single user)

**Admin** → add, edit, or remove recorders. Changes are written to `config.json` and the hub
reconnects without a restart.

| Field | What to enter |
|---|---|
| Name | Friendly label (`Home`) |
| Id | Optional; unique on this hub (`home`). Auto-filled from the name when adding |
| Recorder address | Dashboard URL (`http://host:8080`) |
| Access token | `trp_…` if TRP signing-in is on; otherwise empty |

---

## Config file (optional)

[`config.example.json`](config.example.json) shows the shape. Useful fields:

| Field | Meaning |
|---|---|
| `listen.host` / `listen.port` | Where the hub’s web UI and WebSocket listen (default `0.0.0.0:9090`) |
| `auth` | Only `"off"` in this version |
| `recorders[].id` | Stable id (unique on this hub) |
| `recorders[].label` | Display name |
| `recorders[].url` | `ws://` or `wss://` … `/api/ws` |
| `recorders[].token` | Optional `trp_…` |

`HUB_CONFIG` can point at another path (default `config.json`). Prefer Admin for day-to-day changes.

---

## Develop

```bash
npm test            # hub unit tests
npm run build:web   # Preact listen UI → public/
npm run dev         # hub server (serves public/)
npm run dev:web     # Vite on :5173, proxies API/WS to :9090
npm run build && npm start
```

API sketch: `GET /health`, `GET /catalog`, `GET|POST /api/recorders`,  
`PUT|DELETE /api/recorders/:id`, `WS /ws`.

---

## Roadmap (not in this version)

- Google / GitHub / OIDC / reverse-proxy login  
- Per-user recorders and invite links  
- Map / distance-ordered talkgroup pickers  
- Pointing the full Live Console UI at the hub  

## License

GPL-3.0-or-later.

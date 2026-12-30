# Live Console Hub

A **pull-hub** for [Trunk Recorder Pro](https://github.com/robotastic/trunk-recorder-pro): one
upstream control + listen connection per recorder, fan-out to many
[Live Console](https://github.com/aaknitt/trunk-liveconsole) clients.

On a Tailnet or LAN you can run with **auth off**. A public/cloud deploy will use pluggable
identity later (Google / GitHub / OIDC / reverse-proxy); that is not in this version.

This is its own product. The Live Console interface stays a separate repo and will point at a
hub once the hub’s listen API is wired in the client.

## What it does (0.1)

- Reads `config.json`: bind address and a list of recorders (`id`, `ws://…/api/ws`, optional `token`)
- Opens a **control** WebSocket to each TRP (no browser `Origin`), keeps `hello` / `config` /
  `talkgroups`, reconnects on drop
- Serves **`GET /health`**, **`GET /catalog`**, and **`WS /ws`**
- Clients receive a merged **catalog** (systems and talkgroups tagged with `recorder` id)
- Client `listen` with `{ filters: [{ recorder, system, talkgroup? }, …] }` — per-recorder filter
  **union** on one upstream listen; audio is fan’d out as hub-wrapped binary frames

## Quick start

```bash
cp config.example.json config.json
# edit recorders[].url (and token if the recorder has signing in on)
npm ci
npm test
npm run dev
```

Then:

- `http://127.0.0.1:9090/health`
- `http://127.0.0.1:9090/catalog`
- WebSocket `ws://127.0.0.1:9090/ws`

```js
const ws = new WebSocket("ws://127.0.0.1:9090/ws");
ws.onmessage = (ev) => {
  if (typeof ev.data === "string") console.log(JSON.parse(ev.data));
};
ws.onopen = () => {
  ws.send(JSON.stringify({
    type: "listen",
    on: true,
    filters: [{ recorder: "home", system: "dcfd", talkgroup: 101 }],
  }));
};
```

Hub audio frames start with byte `0x48` (`H`), then a length-prefixed recorder id (UTF-8), then
the original TRP PCM (`2`) or Opus (`3`) frame.

## Config

See [`config.example.json`](config.example.json).

| Field | |
|---|---|
| `listen.host` / `listen.port` | HTTP + WebSocket bind |
| `auth` | Only `"off"` in 0.1 |
| `recorders[].id` | Stable id clients put on filters |
| `recorders[].url` | `ws://` or `wss://` … `/api/ws` |
| `recorders[].token` | Optional `trp_…` access token |

`HUB_CONFIG` may point at another config path (default `config.json`).

## Auth (roadmap)

| Mode | When |
|---|---|
| `off` | Private Tailnet / LAN (this version) |
| OIDC / Google / GitHub | Cloud or shared host |
| Reverse-proxy | Self-host behind Authelia / Cloudflare Access / etc. |

Per-user TRP registration, invite links, and ACLs come with real auth. Hub → TRP auth stays
TRP access tokens, not Google.

## Relation to Live Console

Phase 1 Live Console already shares one listen socket **per browser page**. This hub shares one
listen socket **per recorder across many clients**. Pointing the console UI at the hub is a
follow-on change; the hub API is built first.

## License

GPL-3.0-or-later (same as Live Console).

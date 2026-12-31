# Connecting Trunk Recorder Pro to the Hub

The hub talks to each [Trunk Recorder Pro](https://github.com/robotastic/trunk-recorder-pro)
install in one of two modes. You pick the mode in **Admin → Add instance**. Neither mode
needs a TRP plugin.

| | **Pull** | **Bridge** (companion agent) |
|---|---|---|
| **Who dials** | Hub → TRP | Agent on the TRP machine → hub `/bridge` |
| **Best when** | Hub can reach TRP (LAN, Tailscale, public IP, or tunnel) | TRP is behind NAT / home ISP; you don’t want inbound ports |
| **On the TRP PC** | Nothing extra (TRP only) | Run the companion agent next to TRP |
| **TRP bind** | Often needs to listen beyond localhost | Can stay on `127.0.0.1` |
| **Hub Admin fields** | Dashboard URL + optional View token | Mode = Bridge; then download `bridge.json` |

---

## Pros and cons

### Pull

**Pros**

- No extra process on the TRP machine
- Simple: paste a URL (and token) in Admin
- Easy on the same LAN or Tailnet

**Cons**

- The **hub must open a connection to TRP** (port reachable from the hub host)
- Home NAT usually needs Tailscale, a tunnel (e.g. Cloudflare), or port forward
- Exposing TRP beyond your LAN without a View token is a bad idea

### Bridge

**Pros**

- **Outbound-only** from the TRP network — no inbound ports, no Tailscale required for that feed
- TRP can stay bound to localhost
- Works well for home radios feeding a VPS hub

**Cons**

- You must run and keep running the companion agent (or OS service / binary)
- One more moving part to update and monitor
- Rotating the join token means downloading a new `bridge.json`

---

## What you need for either mode

- A running hub (Admin page) and a running Trunk Recorder Pro
- If TRP **Setup → Access → Sign-in** is on: a **View** user token (`trp_…`)
- Success looks the same: Admin shows **connected** (and a TRP version); Listen lists that
  recorder’s systems and talkgroups

You do **not** need:

- The Live Console TRP *interface* installed (optional; separate from the hub)
- Browser “allowed origins” for the hub’s own upstream connection
- Sharing to the public Trunk Recorder directory

---

## Pull — step by step

1. Make sure the **hub host can reach** TRP’s HTTP port (default `8080`). Same LAN, Tailscale IP,
   public hostname, or a tunnel into TRP are all fine.
2. In TRP **Setup → Access**:
   - Bind so other machines can connect if the hub isn’t on localhost.
   - If Sign-in is on, create a **View** user and **New token**; copy the `trp_…` secret.
3. On the hub: **Admin → Add instance**
   - **Name** — friendly label (e.g. `Home`)
   - **Connection mode** — **Pull**
   - **Address** — dashboard URL as you’d open in a browser (`http://192.168.1.50:8080`,
     `https://radio.tailnet.ts.net`, …)
   - **Access token** — paste `trp_…` if Sign-in is on; leave blank only if Sign-in is off
4. Save. Wait until the instance row shows **connected**.
5. Open **Listen** and confirm systems/talkgroups appear. Set **Sharing** if auth is on.

**If it won’t connect**

- From the hub machine, open the same URL in a browser or `curl` the HTTP origin
- Confirm firewall / Tailscale / tunnel
- Wrong or missing View token when Sign-in is on → auth failures upstream

---

## Bridge — step by step (companion agent)

The companion is a small program in this repo’s `bridge/` folder (or a single-file binary
from CI). It keeps a WebSocket to the hub and relays TRP on your behalf.

### A. Create the hub side

1. Hub **Admin → Add instance**
2. **Name** your recorder; set **Connection mode** to **Bridge**
3. Save — the hub creates a join token and shows a **bridge.json** panel (also
   **Download bridge.json** on the instance row)
4. Download or copy that file onto the **TRP machine**

### B. Prepare Trunk Recorder Pro

1. Leave TRP listening on localhost if you like (`http://127.0.0.1:8080`)
2. If Sign-in is on: put a View token in `bridge.json` as `trpToken` (Admin’s file may leave
   it empty for you to fill)

### C. Run the companion — pick one

#### Option 1 — prebuilt binary (no Node)

Download the matching asset from the latest **[bridge release](https://github.com/aaknitt/trunk-liveconsole-hub/releases?q=bridge-v&expanded=true)**
(tags `bridge-v*`). Direct links for the current release line:

| Platform | Download |
|---|---|
| Linux x86_64 | [liveconsole-bridge-linux-amd64](https://github.com/aaknitt/trunk-liveconsole-hub/releases/latest/download/liveconsole-bridge-linux-amd64) |
| Linux ARM64 (Pi, etc.) | [liveconsole-bridge-linux-arm64](https://github.com/aaknitt/trunk-liveconsole-hub/releases/latest/download/liveconsole-bridge-linux-arm64) |
| Windows x86_64 | [liveconsole-bridge-windows-amd64.exe](https://github.com/aaknitt/trunk-liveconsole-hub/releases/latest/download/liveconsole-bridge-windows-amd64.exe) |
| macOS Intel | [liveconsole-bridge-darwin-amd64](https://github.com/aaknitt/trunk-liveconsole-hub/releases/latest/download/liveconsole-bridge-darwin-amd64) |
| macOS Apple Silicon | [liveconsole-bridge-darwin-arm64](https://github.com/aaknitt/trunk-liveconsole-hub/releases/latest/download/liveconsole-bridge-darwin-arm64) |

Put the binary next to `bridge.json` (Admin downloads that exact filename) and run it
(Linux/macOS: `chmod +x` first):

```bash
./liveconsole-bridge-linux-amd64 bridge.json
```

```powershell
.\liveconsole-bridge-windows-amd64.exe bridge.json
```

GitHub Actions also uploads per-OS **artifacts** on manual workflow runs; those expire after a
few months — prefer the **Release** downloads above for anything you bookmark or script.

#### Option 2 — Node from source

On the TRP machine (Node.js 18+):

```bash
cd bridge
npm ci
npm run build
node dist/index.js /path/to/bridge.json
```

Dev without building:

```bash
npx tsx src/index.ts bridge.json
```

### D. Confirm

- Hub Admin shows **connected** for that instance
- Listen lists talkgroups
- If the agent exits, the hub will show disconnected until it reconnects

### `bridge.json` fields

| Field | Meaning |
|---|---|
| `hubUrl` | Hub origin (`https://…`) — optional if `bridgeUrl` is set |
| `bridgeUrl` | `wss://…/bridge` (or `ws://` on plain HTTP) |
| `token` | Join token from hub Admin (**secret**) |
| `recorderId` | Same id the hub assigned |
| `trpUrl` | Local TRP dashboard URL (usually `http://127.0.0.1:8080`) |
| `trpToken` | TRP View token if Sign-in is on; else `""` |

### Keep it running

Run under systemd, Windows Service, launchd, or Task Scheduler like any long-lived process.
Point the service at the binary or `node dist/index.js /path/to/bridge.json`.

### Rotate the join token

Only when **editing** an existing Bridge instance in Admin: check **Rotate bridge join token**,
save, download a new `bridge.json`, and replace the old file on the TRP machine (restart the
agent). Old tokens stop working.

### Bridge troubleshooting

- **Not connected** — agent not running; wrong `token` / `recorderId`; hub URL should be `wss://`
  when the site is HTTPS
- **Connected but no talkgroups** — check `trpUrl` / `trpToken`; TRP must be up
- After rotate — still using the old `bridge.json`

---

## Checklist

- [ ] Pull: hub can open TRP’s port · Bridge: companion running with matching token  
- [ ] View token / `trpToken` set if TRP Sign-in is on  
- [ ] Admin shows **connected** (and a TRP version)  
- [ ] Listen lists that recorder’s systems and talkgroups  
- [ ] Sharing rules set if the hub uses OIDC  

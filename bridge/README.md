# Live Console Hub — outbound bridge

Small agent that runs **next to Trunk Recorder Pro**. It dials the hub
(`wss://…/bridge`) so the recorder never needs an inbound port, Tailscale, or a
public hostname.

Config is a JSON file (no GUI). Hub Admin → add recorder → **Bridge** → copy the
generated `bridge.json`.

## Requirements

- Node.js 18+ on the TRP machine (Windows, Linux, or macOS)
- TRP reachable at `http://127.0.0.1:8080` (or whatever you set in config)
- Hub recorder entry in **bridge** mode with a matching `recorderId` + `token`

## Setup

```bash
cd bridge
npm ci
npm run build
```

Copy Admin’s JSON to `bridge.json` (or pass a path):

```bash
node dist/index.js bridge.json
```

Dev without building:

```bash
npx tsx src/index.ts bridge.json
```

### `bridge.json`

| Field | Meaning |
|---|---|
| `hubUrl` | Hub origin (`https://…`) — optional if `bridgeUrl` is set |
| `bridgeUrl` | `wss://…/bridge` |
| `token` | Join token from hub Admin (secret) |
| `recorderId` | Same id as on the hub |
| `trpUrl` | Local TRP dashboard URL |
| `trpToken` | TRP View token if signing-in is on; else `""` |

See `config.example.json`.

## Run as a service

Use systemd / Windows Service / launchd the same way you’d run any Node process.
Point `WorkingDirectory` at this folder and start `node dist/index.js /path/to/bridge.json`.

## Single-file binaries (CI)

GitHub Actions (`.github/workflows/bridge-binaries.yml`) cross-compiles with
`bun build --compile` for Linux/Windows/macOS (amd64 + arm64 where applicable).

- Push a tag `bridge-v0.1.0` → builds + GitHub Release (one asset per OS/arch)
- Or run **Bridge binaries** manually → download the artifact for your platform only:
  - `liveconsole-bridge-linux-amd64`
  - `liveconsole-bridge-linux-arm64` (Raspberry Pi 64-bit, etc.)
  - `liveconsole-bridge-windows-amd64`
  - `liveconsole-bridge-darwin-amd64` / `liveconsole-bridge-darwin-arm64`

Operators can skip Node and run the matching binary next to `bridge.json`.

# Live Console Hub — outbound bridge

Small companion that runs **next to Trunk Recorder Pro**. It dials the hub
(`wss://…/bridge`) so the recorder never needs an inbound port, Tailscale, or a
public hostname.

**Operator guide** (Pull vs Bridge, pros/cons, full setup, binaries, troubleshooting):

→ **[docs/connecting.md](../docs/connecting.md)** (also on a running hub at `/docs`)

This file is the short developer / packager reference.

## Quick run

1. Hub Admin → Add instance → **Bridge** → save → download `bridge.json`
2. On the TRP machine:

```bash
cd bridge
npm ci && npm run build
node dist/index.js /path/to/bridge.json
```

Dev without building: `npx tsx src/index.ts bridge.json`

Or use a CI binary next to `bridge.json` (see connecting guide).

## `bridge.json`

| Field | Meaning |
|---|---|
| `hubUrl` | Hub origin (`https://…`) — optional if `bridgeUrl` is set |
| `bridgeUrl` | `wss://…/bridge` |
| `token` | Join token from hub Admin (secret) |
| `recorderId` | Same id as on the hub |
| `trpUrl` | Local TRP dashboard URL |
| `trpToken` | TRP View token if signing-in is on; else `""` |

See `config.example.json`.

## Single-file binaries

Published on GitHub **Releases** when you push a `bridge-v*` tag (see
[releases](https://github.com/aaknitt/trunk-liveconsole-hub/releases?q=bridge-v)):

- `liveconsole-bridge-linux-amd64` / `…-linux-arm64`
- `liveconsole-bridge-windows-amd64.exe`
- `liveconsole-bridge-darwin-amd64` / `…-darwin-arm64`

Latest assets: `https://github.com/aaknitt/trunk-liveconsole-hub/releases/latest/download/<name>`

Workflow: `.github/workflows/bridge-binaries.yml` (`workflow_dispatch` also uploads temporary
Actions artifacts — prefer Releases for operators).

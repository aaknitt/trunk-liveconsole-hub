#!/usr/bin/env bash
set -euo pipefail
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"

ROOT="$(cd "$(dirname "$0")" && pwd)"
UI="$(cd "$ROOT/../trunk-liveconsole" && pwd)"

echo "==> pull liveconsole"
git -C "$UI" pull --ff-only
echo "==> pull hub"
git -C "$ROOT" pull --ff-only

echo "==> npm ci (liveconsole)"
(cd "$UI" && npm ci)
# file:../trunk-liveconsole is flaky with npm ci across npm major versions — install is fine here
echo "==> npm install + build (hub)"
(cd "$ROOT" && npm install && npm run build)

restart_nohup() {
  echo "==> restarting via nohup"
  cd "$ROOT"
  # Kill every hub node; wait until :9090 is free so we don't EADDRINUSE against a zombie.
  pkill -f 'node dist/index.js' 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    if ! ss -ltn 2>/dev/null | grep -q ':9090 '; then
      break
    fi
    pkill -9 -f 'node dist/index.js' 2>/dev/null || true
    sleep 0.5
  done
  if [[ -f .env ]]; then
    set -a
    # shellcheck disable=SC1091
    . ./.env
    set +a
  fi
  nohup node dist/index.js >> /tmp/liveconsole-hub.log 2>&1 &
  echo "PID=$!"
  sleep 2
  curl -fsS http://127.0.0.1:9090/health || true
  echo
}

if systemctl is-enabled liveconsole-hub >/dev/null 2>&1; then
  echo "==> systemctl restart liveconsole-hub"
  if sudo -n systemctl restart liveconsole-hub 2>/dev/null; then
    systemctl --no-pager --full status liveconsole-hub || true
  else
    echo "(sudo needs a password — falling back to nohup)"
    restart_nohup
  fi
else
  restart_nohup
fi

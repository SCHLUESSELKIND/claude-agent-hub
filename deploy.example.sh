#!/usr/bin/env bash
#
# Generic deploy script for agent-hub.
#
# Copy this file to deploy.sh (which is gitignored) or run it directly with
# the required environment variables set. The script is intentionally minimal:
# rsync the source up, install production deps, write a systemd unit, restart.
#
# Usage:
#   DEPLOY_HOST=your.server          \
#   DEPLOY_USER=deploy               \
#   DEPLOY_PATH=/opt/agent-hub       \
#   SERVICE_NAME=agent-hub           \
#   PORT=4242                        \
#       ./deploy.example.sh
#
# Optional:
#   DOMAIN=hub.example.com    # only printed in the reverse-proxy hint
#
# This script does NOT manage TLS or the reverse proxy. Configure Caddy /
# Nginx / Cloudflare separately. See docs/deploy.md.

set -euo pipefail

# ─── Required env ────────────────────────────────────────────────────────────

REQUIRED_ENV=(DEPLOY_HOST DEPLOY_USER DEPLOY_PATH SERVICE_NAME)
MISSING=()
for v in "${REQUIRED_ENV[@]}"; do
  if [[ -z "${!v:-}" ]]; then MISSING+=("$v"); fi
done
if (( ${#MISSING[@]} > 0 )); then
  echo "❌ Missing required environment variables: ${MISSING[*]}" >&2
  echo "   See the comment block at the top of this file." >&2
  exit 1
fi

PORT="${PORT:-4242}"
SSH_TARGET="${DEPLOY_USER}@${DEPLOY_HOST}"

# Refuse obvious production-IP placeholders so a copy-paste doesn't ship.
case "$DEPLOY_HOST" in
  ""|"your.server"|"example.com"|"localhost"|"127.0.0.1")
    echo "❌ DEPLOY_HOST=$DEPLOY_HOST looks like a placeholder. Set a real host." >&2
    exit 1
    ;;
esac

echo "═══════════════════════════════════════"
echo "  agent-hub deploy"
echo "  Target:  $SSH_TARGET:$DEPLOY_PATH"
echo "  Service: $SERVICE_NAME (port $PORT)"
echo "═══════════════════════════════════════"

# ─── 1. Sync source ──────────────────────────────────────────────────────────

echo ""
echo "📦 Syncing source…"
ssh "$SSH_TARGET" "mkdir -p '$DEPLOY_PATH'"
rsync -av --delete \
  --exclude '.git/' \
  --exclude 'node_modules/' \
  --exclude '*.db' \
  --exclude '.env' \
  --exclude 'agents.json' \
  --exclude 'servers.json' \
  ./ "$SSH_TARGET:$DEPLOY_PATH/"

# ─── 2. Install production deps ──────────────────────────────────────────────

echo ""
echo "📦 Installing production dependencies…"
ssh "$SSH_TARGET" "cd '$DEPLOY_PATH' && npm ci --omit=dev"

# ─── 3. Check that .env exists on the server ─────────────────────────────────

echo ""
echo "🔑 Checking .env on the server…"
if ! ssh "$SSH_TARGET" "test -f '$DEPLOY_PATH/.env'"; then
  cat <<EOF
⚠️  $DEPLOY_PATH/.env is missing on the server.
    Create it manually from .env.example:

      ssh $SSH_TARGET
      cd $DEPLOY_PATH
      cp .env.example .env
      \$EDITOR .env

    Then re-run this script.
EOF
  exit 1
fi

# ─── 4. Write systemd unit ──────────────────────────────────────────────────

echo ""
echo "⚙️  Writing systemd unit /etc/systemd/system/${SERVICE_NAME}.service…"
ssh "$SSH_TARGET" "cat > /etc/systemd/system/${SERVICE_NAME}.service" <<UNIT
[Unit]
Description=agent-hub (Self-hosted Claude agent gateway)
After=network.target

[Service]
Type=simple
User=$DEPLOY_USER
WorkingDirectory=$DEPLOY_PATH
EnvironmentFile=$DEPLOY_PATH/.env
Environment=PORT=$PORT
ExecStart=/usr/bin/node $DEPLOY_PATH/server.js
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
UNIT

ssh "$SSH_TARGET" "systemctl daemon-reload && systemctl enable --now ${SERVICE_NAME}"
ssh "$SSH_TARGET" "systemctl restart ${SERVICE_NAME} && sleep 2 && systemctl is-active ${SERVICE_NAME}"

# ─── 5. Reverse-proxy hint (informational only) ──────────────────────────────

cat <<EOF

═══════════════════════════════════════
  ✅ Deployed.

  Local:    http://127.0.0.1:$PORT
  Health:   curl http://127.0.0.1:$PORT/health  (run on the server)

  Reverse proxy / TLS is intentionally out of scope for this script.
  Configure Caddy, Nginx, or Cloudflare separately to forward
  ${DOMAIN:-<your-domain>}  →  127.0.0.1:$PORT

  See docs/deploy.md for details.
═══════════════════════════════════════
EOF

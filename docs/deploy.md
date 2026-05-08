# Deployment

A minimal guide for running `agent-hub` on a Linux VPS. The hub is a single Node.js process — no Docker, no orchestration required, no database server.

## Prerequisites

- A Linux VPS with SSH access and sudo
- `node >= 20` and `npm` on the server (Debian/Ubuntu: `apt install nodejs npm` after enabling NodeSource, or use `nvm`)
- Build tools for `better-sqlite3`: `apt install build-essential python3`
- Your local machine has `rsync` and `ssh` configured for that VPS

## Configure environment variables locally

The deploy script is driven entirely by env vars. None of them are baked into the script.

| Variable | Required | Example |
|---|---|---|
| `DEPLOY_HOST` | yes | `vps.your-domain.tld` |
| `DEPLOY_USER` | yes | `deploy` |
| `DEPLOY_PATH` | yes | `/opt/agent-hub` |
| `SERVICE_NAME` | yes | `agent-hub` |
| `PORT` | no (default `4242`) | `4242` |
| `DOMAIN` | no | `hub.your-domain.tld` (only printed in the final hint) |

The script refuses obvious placeholder values (`your.server`, `example.com`, `localhost`) so a copy-paste cannot accidentally ship.

## First deploy

```bash
# 1. Copy the example script (gitignored target — your real values stay local)
cp deploy.example.sh deploy.sh

# 2. Run it with your env vars
DEPLOY_HOST=vps.your-domain.tld \
DEPLOY_USER=deploy \
DEPLOY_PATH=/opt/agent-hub \
SERVICE_NAME=agent-hub \
  ./deploy.sh
```

On the first run the script will fail because the server's `.env` is missing. That's intentional — secrets should be created **on the server**, never rsynced from your laptop. Follow the printed instructions:

```bash
ssh deploy@vps.your-domain.tld
cd /opt/agent-hub
cp .env.example .env
$EDITOR .env   # set ANTHROPIC_API_KEY and AGENT_HUB_TOKEN at minimum
exit
```

Then run the deploy script again. It will write the systemd unit, enable it, and start the service.

## What the script does on the server

```
/etc/systemd/system/<SERVICE_NAME>.service
└── User=<DEPLOY_USER>
    WorkingDirectory=<DEPLOY_PATH>
    EnvironmentFile=<DEPLOY_PATH>/.env
    Environment=PORT=<PORT>
    ExecStart=/usr/bin/node <DEPLOY_PATH>/server.js
    Restart=on-failure
```

After a successful deploy:

```bash
systemctl status <SERVICE_NAME>
journalctl -fu <SERVICE_NAME>
curl http://127.0.0.1:<PORT>/health
```

## Reverse proxy and TLS

`agent-hub` does not terminate TLS itself. Put it behind a reverse proxy that handles HTTPS and (importantly) WebSocket upgrades. Two minimal sketches:

**Caddy:**

```
hub.your-domain.tld {
    reverse_proxy 127.0.0.1:4242
}
```

**Nginx (essentials only):**

```
location / {
    proxy_pass http://127.0.0.1:4242;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
}
```

Don't forget to point DNS at your server and open `443/tcp` (and `80/tcp` for ACME challenges) on your firewall.

## Hardening checklist

These are not enforced by the hub; do them on the host:

- SSH: `PasswordAuthentication no`, root login by key only
- Firewall: only `22/tcp` and `443/tcp` exposed publicly; `4242` stays loopback-only
- `unattended-upgrades` enabled
- `AGENT_HUB_TOKEN` set to `openssl rand -hex 32`
- `agents.json` and `servers.json` exist on the server but are **not** committed to git
- Reverse proxy enforces an `Origin` allow-list if you only want browser clients from your own domain
- Regular `npm audit` and dependency bumps

## Updating

A subsequent run of `deploy.sh` rsyncs new code, runs `npm ci --omit=dev`, and restarts the service. The `.env`, `agents.json`, `servers.json`, and the SQLite file are never overwritten — they're excluded from rsync.

## Rolling back

There's no built-in rollback. The honest minimum:

```bash
ssh $DEPLOY_USER@$DEPLOY_HOST
cd $DEPLOY_PATH
git stash   # if you tracked your config in git on the server
# or restore from your backup
sudo systemctl restart $SERVICE_NAME
```

For anything more sophisticated (atomic symlink swap, blue/green) wrap this script — that's beyond v0.1.0's scope.

#!/usr/bin/env bash
# Installs or updates MarketSphere on an Ubuntu 22.04 VM WITHOUT Docker (systemd services + Caddy). Run as root. Safe to re-run.
#   vm-setup.sh <domain> <certificate-email> <demo-pay true|false> [git-ref]
set -euo pipefail
DOMAIN="$1"; EMAIL="$2"; DEMO_PAY="${3:-false}"; REF="${4:-origin/main}"
export HOME=/root DEBIAN_FRONTEND=noninteractive
APP=/opt/marketsphere; ENVF=/etc/marketsphere.env; LOG=/var/log/marketsphere-setup.log
exec 3>&1 >>"$LOG" 2>&1
say() { echo "== $*"; echo "== $*" >&3; }
trap 'echo "FAILED - last log lines:" >&3; tail -n 30 "$LOG" >&3' ERR

say "removing Docker if present"
if command -v docker >/dev/null; then
  docker ps -aq | xargs -r docker rm -f
  systemctl disable --now docker docker.socket containerd || true
  apt-get purge -y -qq docker-ce docker-ce-cli containerd.io docker-compose-plugin docker-buildx-plugin docker-ce-rootless-extras || true
  rm -rf /var/lib/docker /var/lib/containerd /etc/apt/sources.list.d/docker.list
fi
[ -f /swapfile ] || { fallocate -l 3G /swapfile; chmod 600 /swapfile; mkswap /swapfile; swapon /swapfile; echo '/swapfile none swap sw 0 0' >> /etc/fstab; }

say "installing packages (Node 22, PostgreSQL 16, Caddy, Python 3.12)"
dpkg --configure -a
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg git openssl
install -d /usr/share/keyrings
if ! command -v node >/dev/null; then curl -fsSL https://deb.nodesource.com/setup_22.x | bash -; apt-get install -y -qq nodejs; fi
if [ ! -f /etc/apt/sources.list.d/pgdg.list ]; then
  curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor --yes -o /usr/share/keyrings/pgdg.gpg
  echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] https://apt.postgresql.org/pub/repos/apt $(. /etc/os-release; echo $VERSION_CODENAME)-pgdg main" > /etc/apt/sources.list.d/pgdg.list
fi
if [ ! -f /etc/apt/sources.list.d/caddy-stable.list ]; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
fi
apt-get update -qq
apt-get install -y -qq postgresql-16 caddy
systemctl enable --now postgresql
[ -x /usr/local/bin/uv ] || curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh

say "fetching source"
id marketsphere >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin marketsphere
[ -d $APP/.git ] || { rm -rf $APP; git clone -q https://github.com/vibhashverma/MarketSphere.git $APP; }
git config --global --add safe.directory $APP
cd $APP; git fetch -q origin; git checkout -qf --detach "$REF"

if [ ! -f $ENVF ]; then
  say "generating secrets and database"
  DBPW=$(openssl rand -hex 24); KEY=$(openssl rand -hex 24)
  MODE=production; [ "$DEMO_PAY" = "true" ] && MODE=development   # development mode enables the SANDBOX "Pay" button
  sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE marketsphere LOGIN PASSWORD '$DBPW'" -c "CREATE DATABASE marketsphere OWNER marketsphere"
  (umask 077; cat > $ENVF <<ENV
NODE_ENV=$MODE
API_PORT=4410
DATABASE_URL=postgresql://marketsphere:$DBPW@127.0.0.1:5432/marketsphere
JWT_ACCESS_SECRET=$(openssl rand -hex 32)
WEBHOOK_SECRET=$(openssl rand -hex 32)
INTERNAL_API_KEY=$KEY
RECOMMENDATION_KEY=$KEY
RECOMMENDATION_URL=http://127.0.0.1:8410
WEB_ORIGIN=https://$DOMAIN
PUBLIC_API_URL=https://$DOMAIN
UPLOAD_DIR=/var/lib/marketsphere/uploads
ENV
  echo "Ms-$(openssl rand -hex 8)" > /root/demo-password)
  printf '%s\n%s\n%s\n' "$DOMAIN" "$EMAIL" "$DEMO_PAY" > /etc/marketsphere.deploy
  touch /root/needs-seed
fi
install -d -o marketsphere -g marketsphere /var/lib/marketsphere/uploads

say "installing dependencies and building (several minutes)"
npm ci --no-audit --no-fund
NEXT_PUBLIC_API_URL="https://$DOMAIN/api/v1" NEXT_TELEMETRY_DISABLED=1 npm run build -w @marketsphere/web
export UV_PYTHON_INSTALL_DIR=/opt/uv-python
[ -x /opt/marketsphere-venv/bin/python ] || uv venv --python 3.12 /opt/marketsphere-venv
uv pip install --python /opt/marketsphere-venv/bin/python -r apps/recommendation/requirements.txt
chmod -R a+rX $APP /opt/marketsphere-venv /opt/uv-python
chown -R marketsphere:marketsphere $APP/apps/web/.next

say "database migrations"
if [ -d /var/backups/marketsphere ] && [ ! -f /root/needs-seed ]; then sudo -u postgres pg_dump marketsphere | gzip > "/var/backups/marketsphere/pre-$(date +%Y%m%d%H%M%S).sql.gz"; fi
install -d -m 700 /var/backups/marketsphere
( set -a; . $ENVF; set +a
  if [ -f /root/needs-seed ]; then
    NODE_ENV=development SEED_DEMO=true node --import tsx apps/api/src/db/bootstrap.ts
    # Replace the demo password that is published in the repository before anything is reachable.
    NEW_PW="$(cat /root/demo-password)" node --import tsx --input-type=module -e '
const { createPool } = await import("./apps/api/src/db.ts");
const { hashPassword } = await import("./apps/api/src/lib/password.ts");
const db = createPool(process.env.DATABASE_URL, 1);
const r = await db.query("UPDATE users SET password_hash=$1 WHERE email LIKE $2", [await hashPassword(process.env.NEW_PW), "%@marketsphere.test"]);
console.log("demo accounts re-keyed:", r.rowCount);
await db.end();'
    rm /root/needs-seed
  else node --import tsx apps/api/src/db/bootstrap.ts
  fi )

say "starting services"
unit() { # name, workdir, command
  cat > /etc/systemd/system/ms-$1.service <<UNIT
[Unit]
Description=MarketSphere $1
After=network.target postgresql.service
[Service]
User=marketsphere
WorkingDirectory=$2
EnvironmentFile=$ENVF
ExecStart=$3
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
UNIT
}
unit api $APP "/usr/bin/node --import tsx apps/api/src/server.ts"
unit worker $APP "/usr/bin/node --import tsx apps/worker/src/index.ts"
unit reco $APP/apps/recommendation "/opt/marketsphere-venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8410 --no-server-header"
unit web $APP/apps/web "/usr/bin/node $APP/node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3000"
systemctl daemon-reload
systemctl enable ms-api ms-worker ms-reco ms-web
systemctl restart ms-reco ms-api ms-worker ms-web
sed -e "s/{\$ACME_EMAIL}/$EMAIL/" -e "s/{\$SITE_DOMAIN}/$DOMAIN/" -e "s/api:4410/127.0.0.1:4410/g" -e "s/web:3000/127.0.0.1:3000/g" docker/Caddyfile > /etc/caddy/Caddyfile
systemctl enable caddy; systemctl restart caddy

for i in $(seq 1 40); do curl -fsS http://127.0.0.1:4410/readyz >/dev/null && curl -fsS -o /dev/null http://127.0.0.1:3000/ && break; sleep 3; done
curl -fsS http://127.0.0.1:4410/readyz >/dev/null
curl -fsS -o /dev/null http://127.0.0.1:3000/
for s in ms-api ms-worker ms-reco ms-web caddy postgresql; do echo "$s: $(systemctl is-active $s)" >&3; done
say "done: https://$DOMAIN"

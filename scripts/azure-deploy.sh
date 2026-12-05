#!/usr/bin/env bash
# One-shot demo deployment to a single Azure VM. Run in Azure Cloud Shell (Bash):  bash azure-deploy.sh you@example.com
# Optional overrides: REGION=southeastasia SIZE=Standard_B2s bash azure-deploy.sh you@example.com
# DEMO_PAY=true enables the sandbox "Pay" button (disabled in production mode by default).
# Creates BILLABLE resources. Remove everything with:  az group delete -n marketsphere-rg
set -euo pipefail
EMAIL="${1:?usage: azure-deploy.sh <email for the HTTPS certificate>}"
REGION="${REGION:-centralindia}"; SIZE="${SIZE:-Standard_B2s}"
RG=marketsphere-rg; VM=marketsphere-vm
LABEL="marketsphere-$(openssl rand -hex 3)"
if az vm show -g $RG -n $VM -o none 2>/dev/null; then
  DOMAIN=$(az vm show -d -g $RG -n $VM --query fqdns -o tsv)
else
  az group create -n $RG -l "$REGION" -o none
  az vm create -g $RG -n $VM --image Ubuntu2204 --size "$SIZE" --admin-username azureuser --generate-ssh-keys \
    --public-ip-sku Standard --public-ip-address-dns-name "$LABEL" --os-disk-size-gb 64 --nsg-rule NONE -o none
  DOMAIN="$LABEL.$REGION.cloudapp.azure.com"
fi
az vm open-port -g $RG -n $VM --port 80,443 --priority 900 -o none

cat > vm-setup.sh <<'VMEOF'
#!/usr/bin/env bash
set -euo pipefail
DOMAIN="$1"; EMAIL="$2"; DEMO_PAY="$3"
export HOME=/root DEBIAN_FRONTEND=noninteractive
if ! command -v docker >/dev/null; then curl -fsSL https://get.docker.com | sh >/var/log/docker-install.log 2>&1; fi
if [ ! -f /swapfile ]; then fallocate -l 2G /swapfile; chmod 600 /swapfile; mkswap /swapfile >/dev/null; swapon /swapfile; echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi
if [ ! -d /opt/marketsphere ]; then git clone -q --branch main https://github.com/vibhashverma/MarketSphere.git /opt/marketsphere; fi
cd /opt/marketsphere
if [ ! -f .env.production ]; then
  umask 077
  cat > .env.production <<ENV
SITE_DOMAIN=$DOMAIN
ACME_EMAIL=$EMAIL
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_ACCESS_SECRET=$(openssl rand -hex 32)
WEBHOOK_SECRET=$(openssl rand -hex 32)
INTERNAL_API_KEY=$(openssl rand -hex 24)
ENV
  echo "Ms-$(openssl rand -hex 8)" > /root/demo-password
fi
DC="docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env.production"
if [ "$DEMO_PAY" = "true" ]; then
  printf 'services:
  api:
    environment:
      NODE_ENV: development
' > docker-compose.demo.yml
  DC="$DC -f docker-compose.demo.yml"
fi
$DC build >/var/log/marketsphere-build.log 2>&1 || { tail -c 2500 /var/log/marketsphere-build.log; exit 1; }
# Seed synthetic demo data, then replace the publicly known demo password BEFORE anything is reachable.
$DC run --rm -T -e NODE_ENV=development -e SEED_DEMO=true migrate >/var/log/marketsphere-seed.log 2>&1 || { tail -c 2500 /var/log/marketsphere-seed.log; exit 1; }
$DC run --rm -T -e NEW_PW="$(cat /root/demo-password)" migrate node --import tsx --input-type=module -e '
const { createPool } = await import("./apps/api/src/db.ts");
const { hashPassword } = await import("./apps/api/src/lib/password.ts");
const db = createPool(process.env.DATABASE_URL, 1);
const r = await db.query("UPDATE users SET password_hash=$1 WHERE email LIKE $2", [await hashPassword(process.env.NEW_PW), "%@marketsphere.test"]);
console.log("demo accounts re-keyed:", r.rowCount);
await db.end();'
$DC up -d >/var/log/marketsphere-up.log 2>&1 || { tail -c 2500 /var/log/marketsphere-up.log; exit 1; }
sleep 45
$DC ps --format 'table {{.Service}}\t{{.Status}}'
curl -sS -o /dev/null -w "HTTPS health check: %{http_code}\n" "https://$DOMAIN/healthz" || echo "HTTPS not ready yet (certificate may take a few minutes)"
echo "SITE: https://$DOMAIN"
echo "Demo logins: admin@ / seller1@ / customer@ marketsphere.test    password: $(cat /root/demo-password)"
VMEOF

echo "Installing and building on the VM (about 10-15 minutes)..."
az vm run-command invoke -g $RG -n $VM --command-id RunShellScript --scripts @vm-setup.sh --parameters "$DOMAIN" "$EMAIL" "${DEMO_PAY:-false}" --query "value[0].message" -o tsv

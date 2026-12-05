#!/usr/bin/env bash
# Deployment to a single Azure VM, without Docker. Run in a Bash shell with a logged-in Azure CLI:  bash azure-deploy.sh you@example.com
# Needs vm-setup.sh next to this file. Overrides: REGION=... SIZE=...   DEMO_PAY=true enables the sandbox "Pay" button.
# Creates BILLABLE resources. Remove everything with:  az group delete -n marketsphere-rg
set -euo pipefail
EMAIL="${1:?usage: azure-deploy.sh <email for the HTTPS certificate>}"
REGION="${REGION:-eastasia}"; SIZE="${SIZE:-Standard_B2als_v2}"
RG=marketsphere-rg; VM=marketsphere-vm
HERE="$(cd "$(dirname "$0")" && pwd)"
if ! az vm show -g $RG -n $VM -o none 2>/dev/null; then
  az group create -n $RG -l "$REGION" -o none
  az vm create -g $RG -n $VM --image Ubuntu2204 --size "$SIZE" --admin-username azureuser --generate-ssh-keys \
    --public-ip-sku Standard --public-ip-address-dns-name "marketsphere-$(openssl rand -hex 3)" --os-disk-size-gb 64 --nsg-rule NONE -o none
fi
DOMAIN=$(az vm show -d -g $RG -n $VM --query fqdns -o tsv | tr -d '\r')
az vm open-port -g $RG -n $VM --port 80,443 --priority 900 -o none
echo "Installing and building on $DOMAIN (about 10-15 minutes)..."
cd "$HERE"
az vm run-command invoke -g $RG -n $VM --command-id RunShellScript --scripts @vm-setup.sh --parameters "$DOMAIN" "$EMAIL" "${DEMO_PAY:-false}" --query "value[0].message" -o tsv
echo "SITE: https://$DOMAIN"
echo "Demo password is stored on the VM in /root/demo-password"

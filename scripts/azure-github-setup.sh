#!/usr/bin/env bash
# Run in Azure Cloud Shell AFTER azure-deploy.sh: lets GitHub Actions (deploy.yml) update the VM over SSH.
set -euo pipefail
RG=marketsphere-rg; VM=marketsphere-vm
rm -f gh_deploy gh_deploy.pub
ssh-keygen -q -t ed25519 -N "" -C github-actions -f gh_deploy
az vm user update -g $RG -n $VM -u azureuser --ssh-key-value "$(cat gh_deploy.pub)" -o none
# GitHub runners use changing IPs, so port 22 is open to the internet; Azure Linux VMs created with SSH keys have password login off.
az vm open-port -g $RG -n $VM --port 22 --priority 910 -o none
echo
echo "Add these in GitHub: repo > Settings > Secrets and variables > Actions > New repository secret"
echo "AZURE_VM_HOST:"; az vm show -d -g $RG -n $VM --query fqdns -o tsv
echo; echo "AZURE_VM_SSH_KEY (copy every line, BEGIN to END; paste only into GitHub, never into a chat):"; cat gh_deploy
rm -f gh_deploy gh_deploy.pub

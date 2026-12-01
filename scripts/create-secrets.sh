#!/usr/bin/env bash
# Creates ./secrets/{jira_client_id,jira_client_secret,gitlab_webhook_secret}, readable only
# by the container user (uid 65532). Prompts without echo; generates the webhook secret.
set -euo pipefail

cd "$(dirname "$0")/.."
umask 077
mkdir -p secrets

read -rp 'Jira OAuth client ID: ' client_id
read -rsp 'Jira OAuth client secret: ' client_secret
echo

printf %s "$client_id" > secrets/jira_client_id
printf %s "$client_secret" > secrets/jira_client_secret
if [[ ! -s secrets/gitlab_webhook_secret ]]; then
  openssl rand -hex 32 | tr -d '\n' > secrets/gitlab_webhook_secret
fi
chmod 400 secrets/*

if [[ $(id -u) -eq 0 ]]; then
  chown 65532:65532 secrets/*
else
  sudo chown 65532:65532 secrets/*
fi

echo "Secrets written to $(pwd)/secrets/"
echo "GitLab webhook secret token (paste into GitLab > Settings > Webhooks):"
sudo cat secrets/gitlab_webhook_secret 2>/dev/null || cat secrets/gitlab_webhook_secret
echo

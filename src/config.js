// SPDX-License-Identifier: GPL-3.0-or-later
// Reads configuration from environment variables. Secrets never get logged.
// Secrets can also be read from files via <NAME>_FILE (e.g. Docker/Kubernetes secrets),
// which keeps them out of `docker inspect` and the process environment.

import { readFileSync } from 'node:fs';

function required(env, name) {
  const file = env[`${name}_FILE`];
  const value = file ? readFileSync(file, 'utf8').trim() : env[name];
  if (!value) throw new Error(`Missing required environment variable ${name} (or ${name}_FILE)`);
  return value;
}

function list(value) {
  return (value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env = process.env) {
  const jiraSite = env.JIRA_SITE ? env.JIRA_SITE.replace(/^https?:\/\//, '').replace(/\/+$/, '') : '';
  const jiraCloudId = env.JIRA_CLOUD_ID || '';
  if (!jiraSite && !jiraCloudId) {
    throw new Error('Set JIRA_CLOUD_ID or JIRA_SITE (e.g. acme.atlassian.net)');
  }

  return {
    host: env.HOST || '0.0.0.0',
    port: Number(env.PORT || 8080),
    tlsCertFile: env.TLS_CERT_FILE || '',
    tlsKeyFile: env.TLS_KEY_FILE || '',
    webhookSecret: required(env, 'GITLAB_WEBHOOK_SECRET'),
    // Optional allowlist of GitLab project paths (path_with_namespace) or group prefixes ("group/").
    allowedProjects: list(env.GITLAB_ALLOWED_PROJECTS),
    // Optional allowlist of Jira project keys; strongly recommended to avoid false matches like "UTF-8".
    jiraProjectKeys: list(env.JIRA_PROJECT_KEYS).map((k) => k.toUpperCase()),
    jiraSite,
    jiraCloudId,
    jiraClientId: required(env, 'JIRA_CLIENT_ID'),
    jiraClientSecret: required(env, 'JIRA_CLIENT_SECRET'),
    atlassianApiBase: env.ATLASSIAN_API_BASE || 'https://api.atlassian.com',
    stateFile: env.STATE_FILE || './data/state.json',
    maxBodyBytes: Number(env.MAX_BODY_BYTES || 10 * 1024 * 1024),
    dryRun: env.DRY_RUN === 'true',
  };
}

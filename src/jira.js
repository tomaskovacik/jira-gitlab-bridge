// SPDX-License-Identifier: GPL-3.0-or-later
// Jira Cloud DevOps API client using OAuth 2.0 client credentials (2LO).
// Credentials are created by a Jira site admin under Apps > OAuth credentials and are
// limited to the Development Information, Builds, Deployments and Feature Flags APIs.
// See https://developer.atlassian.com/cloud/jira/software/integrate-jsw-cloud-with-onpremises-tools/

import { log } from './log.js';

const MAX_ATTEMPTS = 4;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class JiraClient {
  constructor(config, fetchImpl = globalThis.fetch) {
    this.config = config;
    this.fetch = fetchImpl;
    this.cloudId = config.jiraCloudId;
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  async init() {
    if (this.cloudId) return;
    const res = await this.fetch(`https://${this.config.jiraSite}/_edge/tenant_info`);
    if (!res.ok) throw new Error(`Could not resolve cloud ID for ${this.config.jiraSite}: HTTP ${res.status}`);
    this.cloudId = (await res.json()).cloudId;
    log.info('resolved Jira cloud ID', { site: this.config.jiraSite, cloudId: this.cloudId });
  }

  async accessToken() {
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token;
    const res = await this.fetch(`${this.config.atlassianApiBase}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audience: 'api.atlassian.com',
        grant_type: 'client_credentials',
        client_id: this.config.jiraClientId,
        client_secret: this.config.jiraClientSecret,
      }),
    });
    if (!res.ok) throw new Error(`Jira token request failed: HTTP ${res.status}`);
    const body = await res.json();
    this.token = body.access_token;
    this.tokenExpiresAt = Date.now() + (Number(body.expires_in || 900) - 60) * 1000;
    return this.token;
  }

  url(api, path) {
    return `${this.config.atlassianApiBase}/jira/${api}/0.1/cloud/${this.cloudId}${path}`;
  }

  async request(method, url, body) {
    for (let attempt = 1; ; attempt++) {
      const res = await this.fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${await this.accessToken()}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

      if (res.ok) {
        const text = await res.text();
        return text ? JSON.parse(text) : {};
      }
      if (res.status === 401 && attempt === 1) {
        this.token = null; // token revoked or expired early; fetch a new one once
        continue;
      }
      const retryable = res.status === 429 || res.status >= 500;
      const detail = (await res.text()).slice(0, 2000);
      if (!retryable || attempt >= MAX_ATTEMPTS) {
        throw new Error(`Jira ${method} ${url} failed: HTTP ${res.status} ${detail}`);
      }
      const retryAfter = Number.parseInt(res.headers.get('retry-after'), 10);
      const delay = retryAfter >= 0 ? Math.min(retryAfter, 60) * 1000 : 500 * 2 ** attempt;
      log.warn('Jira request throttled or failed, retrying', { status: res.status, attempt, delay });
      await sleep(delay);
    }
  }

  async submit(api, payload) {
    if (this.config.dryRun) {
      log.info('dry run: would submit', { api, payload });
      return {};
    }
    const result = await this.request('POST', this.url(api, '/bulk'), payload);
    logRejections(api, result);
    return result;
  }

  async deleteDevInfoEntity(repositoryId, entityType, entityId) {
    const path = `/repository/${encodeURIComponent(repositoryId)}/${entityType}/${encodeURIComponent(entityId)}`;
    if (this.config.dryRun) {
      log.info('dry run: would delete', { path });
      return;
    }
    await this.request('DELETE', this.url('devinfo', `${path}?_updateSequenceId=${Date.now()}`));
  }
}

function logRejections(api, result) {
  for (const field of ['rejectedEntities', 'rejectedBuilds', 'rejectedDeployments', 'failedRepositories']) {
    const rejected = result?.[field];
    if (rejected && (Array.isArray(rejected) ? rejected.length : Object.keys(rejected).length)) {
      log.warn('Jira rejected entities', { api, rejected });
    }
  }
  const unknown = result?.unknownIssueKeys || result?.unknownAssociations;
  if (unknown && (Array.isArray(unknown) ? unknown.length : Object.keys(unknown).length)) {
    log.warn('Jira reported unknown issue keys', { api, unknown });
  }
}

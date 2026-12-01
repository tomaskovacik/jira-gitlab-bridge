// SPDX-License-Identifier: GPL-3.0-or-later
// Pure mappings from GitLab webhook payloads to Jira DevOps API payloads.

import { createHash } from 'node:crypto';

export const ZERO_SHA = '0000000000000000000000000000000000000000';

// GitLab uses both ISO 8601 and "2024-01-02 03:04:05 UTC" formats depending on the hook.
export function isoDate(value) {
  if (!value) return new Date().toISOString();
  const date = new Date(String(value).replace(/ UTC$/, 'Z').replace(/^(\d{4}-\d{2}-\d{2}) /, '$1T'));
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

// Jira entity IDs must be stable; branch names can contain characters that are unsafe in URLs.
export function branchId(name) {
  return createHash('sha256').update(name).digest('hex');
}

function shortHash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

export function branchFromRef(ref) {
  return ref?.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null;
}

function repository(project, updateSequenceId) {
  return {
    id: String(project.id),
    name: project.path_with_namespace || project.name,
    url: project.web_url,
    updateSequenceId,
  };
}

function commitEntity(commit, issueKeys, updateSequenceId) {
  return {
    id: commit.id,
    issueKeys,
    updateSequenceId,
    hash: commit.id,
    displayId: commit.id.slice(0, 8),
    message: (commit.message || commit.title || '').slice(0, 1024),
    author: { name: commit.author?.name || 'unknown', email: commit.author?.email || undefined },
    fileCount: (commit.added?.length || 0) + (commit.modified?.length || 0) + (commit.removed?.length || 0),
    url: commit.url,
    authorTimestamp: isoDate(commit.timestamp),
    flags: /^Merge (branch|remote-tracking branch) /.test(commit.message || '') ? ['MERGE_COMMIT'] : [],
  };
}

// Push hook -> devinfo payload with commits and the branch. Returns null when nothing references an issue.
export function pushToDevInfo(payload, keysOf, updateSequenceId = Date.now()) {
  const branch = branchFromRef(payload.ref);
  if (!branch || payload.after === ZERO_SHA) return null;
  const project = payload.project;

  const commits = [];
  const allKeys = new Set();
  for (const commit of payload.commits || []) {
    const keys = keysOf([commit.message]);
    keys.forEach((k) => allKeys.add(k));
    if (keys.length) commits.push(commitEntity(commit, keys, updateSequenceId));
  }

  const branchKeys = keysOf([branch]);
  const head = (payload.commits || []).find((c) => c.id === payload.after);
  if (head) keysOf([head.message]).forEach((k) => branchKeys.includes(k) || branchKeys.push(k));

  const branches = [];
  if (branchKeys.length) {
    const lastCommit = head
      ? commitEntity(head, branchKeys, updateSequenceId)
      : commitEntity(
          { id: payload.after, message: '(commit details not included in push event)', url: `${project.web_url}/-/commit/${payload.after}`, author: { name: payload.user_name } },
          branchKeys,
          updateSequenceId,
        );
    branches.push({
      id: branchId(branch),
      issueKeys: branchKeys,
      name: branch,
      lastCommit,
      url: `${project.web_url}/-/tree/${encodePath(branch)}`,
      createPullRequestUrl: `${project.web_url}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(branch)}`,
      updateSequenceId,
    });
  }

  if (!commits.length && !branches.length) return null;
  return {
    payload: { repositories: [{ ...repository(project, updateSequenceId), commits, branches }] },
    keys: [...new Set([...allKeys, ...branchKeys])],
  };
}

const MR_STATUS = { opened: 'OPEN', reopened: 'OPEN', locked: 'OPEN', merged: 'MERGED', closed: 'DECLINED' };

export function mergeRequestToDevInfo(payload, keysOf, updateSequenceId = Date.now()) {
  const mr = payload.object_attributes;
  const keys = keysOf([mr.title, mr.source_branch, mr.description]);
  if (!keys.length) return null;
  let status = MR_STATUS[mr.state] || 'UNKNOWN';
  if (status === 'OPEN' && (mr.draft || mr.work_in_progress)) status = 'DRAFT';

  return {
    repositories: [
      {
        ...repository(payload.project, updateSequenceId),
        pullRequests: [
          {
            id: String(mr.iid),
            issueKeys: keys,
            updateSequenceId,
            status,
            title: mr.title.slice(0, 1024),
            author: { name: payload.user?.name || 'unknown' },
            commentCount: 0,
            sourceBranch: mr.source_branch,
            sourceBranchUrl: `${payload.project.web_url}/-/tree/${encodePath(mr.source_branch)}`,
            destinationBranch: mr.target_branch,
            lastUpdate: isoDate(mr.updated_at),
            url: mr.url,
            displayId: `!${mr.iid}`,
          },
        ],
      },
    ],
  };
}

const BUILD_STATE = {
  created: 'pending',
  waiting_for_resource: 'pending',
  preparing: 'pending',
  pending: 'pending',
  scheduled: 'pending',
  manual: 'pending',
  running: 'in_progress',
  success: 'successful',
  failed: 'failed',
  canceled: 'cancelled',
  canceling: 'cancelled',
  skipped: 'cancelled',
};

export function pipelineToBuild(payload, keys, updateSequenceNumber = Date.now()) {
  if (!keys.length) return null;
  const pipeline = payload.object_attributes;
  const project = payload.project;
  const ref = pipeline.ref;
  return {
    builds: [
      {
        schemaVersion: '1.0',
        pipelineId: `${project.id}-${shortHash(ref)}`,
        buildNumber: Number(pipeline.iid || pipeline.id),
        updateSequenceNumber,
        displayName: `${project.path_with_namespace} (${ref})`,
        description: pipeline.name || undefined,
        label: `#${pipeline.iid || pipeline.id}`,
        url: pipeline.url || `${project.web_url}/-/pipelines/${pipeline.id}`,
        state: BUILD_STATE[pipeline.status] || 'unknown',
        lastUpdated: isoDate(pipeline.finished_at || pipeline.created_at),
        issueKeys: keys.slice(0, 500),
        references: [
          {
            commit: { id: pipeline.sha, repositoryUri: project.web_url },
            ref: { name: ref, uri: `${project.web_url}/-/tree/${encodePath(ref)}` },
          },
        ],
      },
    ],
  };
}

const DEPLOYMENT_STATE = {
  created: 'pending',
  blocked: 'pending',
  running: 'in_progress',
  success: 'successful',
  failed: 'failed',
  canceled: 'cancelled',
  skipped: 'cancelled',
};

const ENVIRONMENT_TYPES = ['production', 'staging', 'testing', 'development'];

export function environmentType(tier, name) {
  if (ENVIRONMENT_TYPES.includes(tier)) return tier;
  const n = String(name || '').toLowerCase();
  if (/prod/.test(n)) return 'production';
  if (/stag|pre-?prod|uat/.test(n)) return 'staging';
  if (/test|qa/.test(n)) return 'testing';
  if (/dev|review/.test(n)) return 'development';
  return 'unmapped';
}

export function deploymentToJira(payload, keys, updateSequenceNumber = Date.now()) {
  if (!keys.length) return null;
  const project = payload.project;
  const environment = payload.environment;
  return {
    deployments: [
      {
        schemaVersion: '1.0',
        deploymentSequenceNumber: Number(payload.deployment_id),
        updateSequenceNumber,
        associations: [{ associationType: 'issueKeys', values: keys.slice(0, 500) }],
        displayName: `${project.path_with_namespace} → ${environment}`,
        url: payload.deployable_url || `${project.web_url}/-/environments`,
        description: (payload.commit_title || `Deployment of ${payload.ref}`).slice(0, 255),
        lastUpdated: isoDate(payload.status_changed_at),
        label: payload.short_sha,
        state: DEPLOYMENT_STATE[payload.status] || 'unknown',
        pipeline: {
          id: `${project.id}-${shortHash(environment)}`,
          displayName: `${project.path_with_namespace} (${payload.ref})`,
          url: payload.deployable_url || project.web_url,
        },
        environment: {
          id: `${project.id}-${shortHash(environment)}`,
          displayName: environment,
          type: environmentType(payload.environment_tier, environment),
        },
      },
    ],
  };
}

export function featureFlagToJira(payload, keysOf, updateSequenceId = Date.now()) {
  const flag = payload.object_attributes;
  const keys = keysOf([flag.name, flag.description]);
  if (!keys.length) return null;
  const project = payload.project;
  const url = `${project.web_url}/-/feature_flags/${flag.iid || flag.id}/edit`;
  const now = new Date().toISOString();
  return {
    flags: [
      {
        schemaVersion: '1.0',
        id: `${project.id}-${flag.id}`,
        key: flag.name,
        updateSequenceId,
        displayName: `${flag.name} (${project.path_with_namespace})`,
        issueKeys: keys.slice(0, 500),
        summary: { url, status: { enabled: Boolean(flag.active) }, lastUpdated: now },
        details: [
          {
            url,
            lastUpdated: now,
            environment: { name: 'All environments' },
            status: { enabled: Boolean(flag.active) },
          },
        ],
      },
    ],
  };
}

// SPDX-License-Identifier: GPL-3.0-or-later
// Trimmed GitLab webhook payloads (shapes from https://docs.gitlab.com/user/project/integrations/webhook_events/).

export const project = {
  id: 42,
  name: 'api',
  path_with_namespace: 'acme/api',
  web_url: 'https://gitlab.example.com/acme/api',
};

export const push = {
  object_kind: 'push',
  ref: 'refs/heads/ABC-1-login-fix',
  before: '1111111111111111111111111111111111111111',
  after: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  user_name: 'Jane Dev',
  project,
  commits: [
    {
      id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      message: 'ABC-2 refactor session store\n',
      timestamp: '2026-11-30T10:00:00+01:00',
      url: 'https://gitlab.example.com/acme/api/-/commit/aaaaaaaa',
      author: { name: 'Jane Dev', email: 'jane@example.com' },
      added: ['a.js'],
      modified: ['b.js'],
      removed: [],
    },
    {
      id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      message: 'Fix typo, UTF-8 handling\n',
      timestamp: '2026-11-30T10:05:00+01:00',
      url: 'https://gitlab.example.com/acme/api/-/commit/bbbbbbbb',
      author: { name: 'Jane Dev', email: 'jane@example.com' },
      added: [],
      modified: ['c.js'],
      removed: [],
    },
  ],
};

export const mergeRequest = {
  object_kind: 'merge_request',
  user: { name: 'Jane Dev' },
  project,
  object_attributes: {
    iid: 7,
    title: 'Draft: ABC-1 Fix login',
    description: 'Also touches ABC-3',
    state: 'opened',
    draft: true,
    source_branch: 'ABC-1-login-fix',
    target_branch: 'main',
    updated_at: '2026-11-30 09:10:11 UTC',
    url: 'https://gitlab.example.com/acme/api/-/merge_requests/7',
  },
};

export const pipeline = {
  object_kind: 'pipeline',
  project,
  object_attributes: {
    id: 9001,
    iid: 55,
    ref: 'ABC-1-login-fix',
    sha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    status: 'success',
    created_at: '2026-11-30 09:00:00 UTC',
    finished_at: '2026-11-30 09:05:00 UTC',
    url: 'https://gitlab.example.com/acme/api/-/pipelines/9001',
  },
  commit: { id: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', message: 'Fix typo' },
};

export const deployment = {
  object_kind: 'deployment',
  status: 'success',
  status_changed_at: '2026-11-30 09:20:00 +0100',
  deployment_id: 15,
  deployable_id: 796,
  deployable_url: 'https://gitlab.example.com/acme/api/-/jobs/796',
  environment: 'production',
  environment_tier: 'production',
  project,
  short_sha: 'bbbbbbbb',
  commit_url: 'https://gitlab.example.com/acme/api/-/commit/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  commit_title: 'Fix typo',
  ref: 'ABC-1-login-fix',
};

export const featureFlag = {
  object_kind: 'feature_flag',
  project,
  object_attributes: { id: 6, iid: 2, name: 'abc-4_new_checkout', description: 'Rollout for ABC-4', active: true },
};

// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, isProjectAllowed } from '../src/server.js';
import { createHandler } from '../src/handler.js';
import { JiraClient } from '../src/jira.js';
import { StateStore } from '../src/store.js';
import * as fx from './fixtures.js';

function fakeAtlassian() {
  const calls = [];
  let tokenRequests = 0;
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith('/oauth/token')) {
      tokenRequests++;
      assert.equal(body.grant_type, 'client_credentials');
      return Response.json({ access_token: `tok${tokenRequests}`, expires_in: 900 });
    }
    calls.push({ method: init.method, url, body, auth: init.headers.Authorization });
    return Response.json({}, { status: init.method === 'DELETE' ? 202 : 202 });
  };
  return { calls, fetchImpl, tokenRequests: () => tokenRequests };
}

async function setup(overrides = {}) {
  const config = {
    webhookSecret: 's3cret',
    allowedProjects: [],
    jiraProjectKeys: ['ABC'],
    jiraCloudId: 'cloud-1',
    jiraClientId: 'id',
    jiraClientSecret: 'secret',
    atlassianApiBase: 'https://api.atlassian.test',
    maxBodyBytes: 1024 * 1024,
    dryRun: false,
    ...overrides,
  };
  const atlassian = fakeAtlassian();
  const jira = new JiraClient(config, atlassian.fetchImpl);
  const stateFile = join(await mkdtemp(join(tmpdir(), 'jira-gitlab-bridge-')), 'state.json');
  const store = new StateStore(stateFile);
  const { listener, queue } = createApp({ config, handle: createHandler({ config, jira, store }) });
  const server = createServer(listener);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (payload, token = 's3cret') =>
    fetch(`${base}/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Gitlab-Token': token },
      body: JSON.stringify(payload),
    });
  return { atlassian, store, stateFile, queue, server, post, base };
}

test('rejects requests with a missing or wrong token', async (t) => {
  const { server, post, base, atlassian } = await setup();
  t.after(() => server.close());
  assert.equal((await post(fx.push, 'nope')).status, 401);
  assert.equal((await fetch(`${base}/webhook`, { method: 'POST', body: '{}' })).status, 401);
  assert.equal(atlassian.calls.length, 0);
});

test('enforces the project allowlist', async (t) => {
  const { server, post } = await setup({ allowedProjects: ['other/'] });
  t.after(() => server.close());
  assert.equal((await post(fx.push)).status, 403);
  assert.ok(isProjectAllowed('acme/api', ['acme/']));
  assert.ok(!isProjectAllowed('acme-evil/api', ['acme/']));
});

test('end to end: push, MR, pipeline, deployment, feature flag, branch delete', async (t) => {
  const { server, post, queue, atlassian, store, stateFile } = await setup();
  t.after(() => server.close());

  for (const event of [fx.push, fx.mergeRequest, fx.pipeline, fx.deployment, fx.featureFlag]) {
    assert.equal((await post(event)).status, 202);
  }
  await post({ ...fx.push, after: '0000000000000000000000000000000000000000', commits: [] });
  await queue.drain();

  const urls = atlassian.calls.map((c) => `${c.method} ${c.url.replace('https://api.atlassian.test/jira/', '')}`);
  assert.deepEqual(urls, [
    'POST devinfo/0.1/cloud/cloud-1/bulk',
    'POST devinfo/0.1/cloud/cloud-1/bulk',
    'POST builds/0.1/cloud/cloud-1/bulk',
    'POST deployments/0.1/cloud/cloud-1/bulk',
    'POST featureflags/0.1/cloud/cloud-1/bulk',
    urls[5],
  ]);
  assert.match(urls[5], /^DELETE devinfo\/0\.1\/cloud\/cloud-1\/repository\/42\/branch\/[0-9a-f]{64}\?_updateSequenceId=\d+$/);
  assert.ok(atlassian.calls.every((c) => c.auth === 'Bearer tok1'));
  assert.equal(atlassian.tokenRequests(), 1);

  // Pipeline and deployment pick up ABC-2 from the earlier push even though their payloads don't mention it.
  assert.deepEqual(atlassian.calls[2].body.builds[0].issueKeys.sort(), ['ABC-1', 'ABC-2']);
  assert.deepEqual(atlassian.calls[3].body.deployments[0].associations[0].values.sort(), ['ABC-1', 'ABC-2']);

  await store.flush();
  const saved = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.equal(saved.deployments['42:production'], 1);
});

test('second deployment to same environment only includes new pushes', async (t) => {
  const { server, post, queue, atlassian } = await setup();
  t.after(() => server.close());

  await post(fx.push);
  await post(fx.deployment);
  const nextSha = 'cccccccccccccccccccccccccccccccccccccccc';
  await post({
    ...fx.push,
    before: fx.push.after,
    after: nextSha,
    commits: [{ ...fx.push.commits[0], id: nextSha, message: 'ABC-9 follow-up' }],
  });
  await post({ ...fx.deployment, deployment_id: 16, commit_url: `x/-/commit/${nextSha}`, commit_title: 'follow-up' });
  await queue.drain();

  const deployments = atlassian.calls.filter((c) => c.url.includes('/deployments/'));
  assert.deepEqual(deployments[1].body.deployments[0].associations[0].values.sort(), ['ABC-1', 'ABC-9']);
});

test('retries on 429 with Retry-After and refreshes token on 401', async () => {
  let n = 0;
  const seen = [];
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/oauth/token')) return Response.json({ access_token: `t${++n}`, expires_in: 900 });
    seen.push(init.headers.Authorization);
    if (seen.length === 1) return new Response('', { status: 401 });
    if (seen.length === 2) return new Response('', { status: 429, headers: { 'Retry-After': '0' } });
    return Response.json({ acceptedBuilds: [] }, { status: 202 });
  };
  const jira = new JiraClient({ jiraCloudId: 'c', atlassianApiBase: 'https://a', jiraClientId: 'i', jiraClientSecret: 's' }, fetchImpl);
  await jira.submit('builds', { builds: [] });
  assert.deepEqual(seen, ['Bearer t1', 'Bearer t2', 'Bearer t2']);
});

// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractIssueKeys } from '../src/issueKeys.js';
import {
  branchId,
  deploymentToJira,
  environmentType,
  featureFlagToJira,
  isoDate,
  mergeRequestToDevInfo,
  pipelineToBuild,
  pushToDevInfo,
} from '../src/transform.js';
import * as fx from './fixtures.js';

const keysOf = (texts) => extractIssueKeys(texts, ['ABC']);

test('extractIssueKeys finds keys, dedupes, and honours the project allowlist', () => {
  assert.deepEqual(extractIssueKeys(['ABC-1 and abc-1, DEF-22', 'feature/xyz-3-thing']), ['ABC-1', 'DEF-22', 'XYZ-3']);
  assert.deepEqual(extractIssueKeys(['UTF-8 ABC-12'], ['ABC']), ['ABC-12']);
  assert.deepEqual(extractIssueKeys(['ABC-0 XABC-1x']), []);
});

test('isoDate normalises GitLab date formats', () => {
  assert.equal(isoDate('2026-11-30 09:10:11 UTC'), '2026-11-30T09:10:11.000Z');
  assert.equal(isoDate('2026-11-30T10:00:00+01:00'), '2026-11-30T09:00:00.000Z');
});

test('push maps commits with keys and the branch', () => {
  const { payload, keys } = pushToDevInfo(fx.push, keysOf, 1);
  const repo = payload.repositories[0];
  assert.equal(repo.id, '42');
  assert.deepEqual(repo.commits.map((c) => c.id), [fx.push.commits[0].id]); // commit without key is skipped
  assert.equal(repo.commits[0].fileCount, 2);
  assert.equal(repo.branches[0].name, 'ABC-1-login-fix');
  assert.equal(repo.branches[0].id, branchId('ABC-1-login-fix'));
  assert.equal(repo.branches[0].lastCommit.id, fx.push.after);
  assert.deepEqual(keys.sort(), ['ABC-1', 'ABC-2']);
});

test('push without issue keys or to a tag produces nothing', () => {
  assert.equal(pushToDevInfo({ ...fx.push, ref: 'refs/heads/main', commits: [fx.push.commits[1]] }, keysOf), null);
  assert.equal(pushToDevInfo({ ...fx.push, ref: 'refs/tags/v1' }, keysOf), null);
});

test('merge request maps to a draft pull request', () => {
  const pr = mergeRequestToDevInfo(fx.mergeRequest, keysOf, 1).repositories[0].pullRequests[0];
  assert.equal(pr.status, 'DRAFT');
  assert.equal(pr.displayId, '!7');
  assert.deepEqual(pr.issueKeys, ['ABC-1', 'ABC-3']);
  assert.equal(pr.lastUpdate, '2026-11-30T09:10:11.000Z');
  const merged = { ...fx.mergeRequest, object_attributes: { ...fx.mergeRequest.object_attributes, state: 'merged' } };
  assert.equal(mergeRequestToDevInfo(merged, keysOf).repositories[0].pullRequests[0].status, 'MERGED');
});

test('pipeline maps to a build', () => {
  const build = pipelineToBuild(fx.pipeline, ['ABC-1'], 1).builds[0];
  assert.equal(build.state, 'successful');
  assert.equal(build.buildNumber, 55);
  assert.equal(build.references[0].commit.id, fx.pipeline.object_attributes.sha);
  assert.equal(pipelineToBuild(fx.pipeline, []), null);
});

test('deployment maps state and environment', () => {
  const dep = deploymentToJira(fx.deployment, ['ABC-1'], 1).deployments[0];
  assert.equal(dep.state, 'successful');
  assert.equal(dep.environment.type, 'production');
  assert.deepEqual(dep.associations, [{ associationType: 'issueKeys', values: ['ABC-1'] }]);
  assert.equal(environmentType(undefined, 'review/abc-1'), 'development');
  assert.equal(environmentType(undefined, 'eu-west'), 'unmapped');
});

test('feature flag maps keys from name and description', () => {
  const flag = featureFlagToJira(fx.featureFlag, keysOf, 1).flags[0];
  assert.deepEqual(flag.issueKeys, ['ABC-4']);
  assert.equal(flag.summary.status.enabled, true);
  assert.equal(flag.id, '42-6');
});

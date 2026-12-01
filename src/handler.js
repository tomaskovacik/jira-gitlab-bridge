// SPDX-License-Identifier: GPL-3.0-or-later
// Routes GitLab webhook events to the Jira DevOps APIs.

import { log } from './log.js';
import { extractIssueKeys } from './issueKeys.js';
import {
  ZERO_SHA,
  branchFromRef,
  branchId,
  deploymentToJira,
  featureFlagToJira,
  mergeRequestToDevInfo,
  pipelineToBuild,
  pushToDevInfo,
} from './transform.js';

export function createHandler({ config, jira, store }) {
  const keysOf = (texts) => extractIssueKeys(texts, config.jiraProjectKeys);

  const handlers = {
    async push(payload) {
      const branch = branchFromRef(payload.ref);
      if (!branch) return;
      const projectId = payload.project.id;

      if (payload.after === ZERO_SHA) {
        store.deleteRef(projectId, branch);
        if (keysOf([branch]).length) {
          await jira.deleteDevInfoEntity(String(projectId), 'branch', branchId(branch));
        }
        return;
      }

      const result = pushToDevInfo(payload, keysOf);
      store.recordPush(projectId, branch, {
        head: payload.after,
        shas: (payload.commits || []).map((c) => c.id),
        keys: result?.keys || [],
      });
      if (result) await jira.submit('devinfo', result.payload);
    },

    async merge_request(payload) {
      const body = mergeRequestToDevInfo(payload, keysOf);
      if (body) await jira.submit('devinfo', body);
    },

    async pipeline(payload) {
      const pipeline = payload.object_attributes;
      const keys = new Set([
        ...keysOf([pipeline.ref, payload.commit?.message, payload.merge_request?.title]),
        ...store.keysForSha(payload.project.id, pipeline.ref, pipeline.sha),
      ]);
      const body = pipelineToBuild(payload, [...keys]);
      if (body) await jira.submit('builds', body);
    },

    async deployment(payload) {
      const projectId = payload.project.id;
      const sha = payload.commit_url?.split('/').pop();
      const pending = store.keysSinceLastDeployment(projectId, payload.environment, payload.ref, sha);
      const keys = new Set([...keysOf([payload.ref, payload.commit_title]), ...pending.keys]);
      const body = deploymentToJira(payload, [...keys]);
      if (body) await jira.submit('deployments', body);
      if (payload.status === 'success') store.markDeployed(projectId, payload.environment, pending.upToSeq);
    },

    async feature_flag(payload) {
      const body = featureFlagToJira(payload, keysOf);
      if (body) await jira.submit('featureflags', body);
    },
  };

  return async function handle(payload) {
    const kind = payload?.object_kind;
    const handler = handlers[kind];
    if (!handler) {
      log.info('ignoring unsupported event', { kind });
      return;
    }
    await handler(payload);
    log.info('processed event', { kind, project: payload.project?.path_with_namespace });
  };
}

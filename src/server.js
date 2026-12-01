// SPDX-License-Identifier: GPL-3.0-or-later
// HTTP(S) server receiving GitLab webhooks. Inbound traffic comes only from GitLab;
// outbound traffic goes only to api.atlassian.com (and <site>.atlassian.net once at
// startup if JIRA_CLOUD_ID is not set). Jira never calls this service or GitLab.

import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { createHash, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { createHandler } from './handler.js';
import { JiraClient } from './jira.js';
import { log } from './log.js';
import { StateStore } from './store.js';

function secretMatches(provided, expected) {
  if (typeof provided !== 'string') return false;
  // Hash both sides so lengths match and the comparison is constant-time.
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function isProjectAllowed(path, allowed) {
  if (!allowed.length) return true;
  return allowed.some((entry) => (entry.endsWith('/') ? path?.startsWith(entry) : path === entry));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Events are processed sequentially so that pushes are recorded before the
// pipelines/deployments that reference them. GitLab gets a response immediately.
function createQueue(handle) {
  let tail = Promise.resolve();
  let depth = 0;
  return {
    get depth() {
      return depth;
    },
    push(payload) {
      depth++;
      tail = tail
        .then(() => handle(payload))
        .catch((err) => log.error('event processing failed', { kind: payload?.object_kind, error: err.message }))
        .finally(() => depth--);
      return tail;
    },
    drain: () => tail,
  };
}

export function createApp({ config, handle }) {
  const queue = createQueue(handle);

  const listener = async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    try {
      if (req.method === 'GET' && req.url === '/healthz') return send(200, { ok: true, queue: queue.depth });
      if (req.method !== 'POST' || req.url !== '/webhook') return send(404, { error: 'not found' });
      if (!secretMatches(req.headers['x-gitlab-token'], config.webhookSecret)) {
        log.warn('rejected webhook with invalid token', { remote: req.socket.remoteAddress });
        return send(401, { error: 'unauthorized' });
      }

      const payload = JSON.parse((await readBody(req, config.maxBodyBytes)).toString('utf8'));
      const projectPath = payload?.project?.path_with_namespace;
      if (!isProjectAllowed(projectPath, config.allowedProjects)) {
        log.warn('ignoring event from project outside allowlist', { project: projectPath });
        return send(403, { error: 'project not allowed' });
      }

      queue.push(payload);
      return send(202, { accepted: true });
    } catch (err) {
      const status = err.status || (err instanceof SyntaxError ? 400 : 500);
      if (status === 500) log.error('request failed', { error: err.message });
      return send(status, { error: status === 500 ? 'internal error' : err.message });
    }
  };

  return { listener, queue };
}

async function main() {
  const config = loadConfig();
  const store = new StateStore(config.stateFile);
  await store.load();
  const jira = new JiraClient(config);
  await jira.init();
  if (!config.dryRun) await jira.accessToken(); // fail fast on bad credentials

  const { listener, queue } = createApp({ config, handle: createHandler({ config, jira, store }) });
  const server =
    config.tlsCertFile && config.tlsKeyFile
      ? createHttpsServer({ cert: readFileSync(config.tlsCertFile), key: readFileSync(config.tlsKeyFile) }, listener)
      : createHttpServer(listener);

  server.listen(config.port, config.host, () =>
    log.info('jira-gitlab-bridge listening', { host: config.host, port: config.port, tls: Boolean(config.tlsCertFile), dryRun: config.dryRun }),
  );

  const shutdown = async (signal) => {
    log.info('shutting down', { signal });
    server.close();
    await queue.drain();
    await store.flush();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    log.error('startup failed', { error: err.message });
    process.exit(1);
  });
}

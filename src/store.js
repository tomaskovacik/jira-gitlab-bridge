// SPDX-License-Identifier: GPL-3.0-or-later
// Small persistent state store (JSON file, atomic writes).
//
// GitLab deployment and pipeline webhooks only carry the head commit, so we remember
// which issue keys each push to a ref introduced. A deployment can then be associated
// with every issue shipped since the previous deployment to the same environment,
// without calling back into GitLab.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { log } from './log.js';

const MAX_PUSHES_PER_REF = 500;

export class StateStore {
  constructor(file) {
    this.file = file;
    this.state = { pushes: {}, deployments: {} };
    this.seq = 0;
    this.saving = null;
    this.saveScheduled = false;
    this.dirty = false;
  }

  async load() {
    if (!this.file) return;
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'));
      this.state = { pushes: data.pushes || {}, deployments: data.deployments || {} };
      this.seq = Number(data.seq || 0);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  // Monotonic counter used to order pushes and deployments independent of clock skew.
  nextSeq() {
    this.seq += 1;
    return this.seq;
  }

  recordPush(projectId, ref, { head, shas, keys }) {
    const id = `${projectId}:${ref}`;
    const pushes = (this.state.pushes[id] ||= []);
    pushes.push({ seq: this.nextSeq(), head, shas, keys });
    if (pushes.length > MAX_PUSHES_PER_REF) pushes.splice(0, pushes.length - MAX_PUSHES_PER_REF);
    this.scheduleSave();
  }

  deleteRef(projectId, ref) {
    delete this.state.pushes[`${projectId}:${ref}`];
    this.scheduleSave();
  }

  // Issue keys of the push(es) that contained the given commit.
  keysForSha(projectId, ref, sha) {
    const keys = new Set();
    for (const push of this.state.pushes[`${projectId}:${ref}`] || []) {
      if (push.head === sha || push.shas.includes(sha)) push.keys.forEach((k) => keys.add(k));
    }
    return [...keys];
  }

  // Issue keys pushed to `ref` after the last successful deployment to `environment`,
  // up to and including the push containing `sha`.
  keysSinceLastDeployment(projectId, environment, ref, sha) {
    const pushes = this.state.pushes[`${projectId}:${ref}`] || [];
    const lastSeq = this.state.deployments[`${projectId}:${environment}`] || 0;
    const target = pushes.findLast((p) => p.head === sha || p.shas.includes(sha));
    const upTo = target ? target.seq : Infinity;
    const keys = new Set();
    for (const push of pushes) {
      if (push.seq > lastSeq && push.seq <= upTo) push.keys.forEach((k) => keys.add(k));
    }
    return { keys: [...keys], upToSeq: target ? target.seq : this.seq };
  }

  markDeployed(projectId, environment, seq) {
    this.state.deployments[`${projectId}:${environment}`] = seq;
    this.scheduleSave();
  }

  scheduleSave() {
    if (!this.file) return;
    this.dirty = true;
    if (this.saveScheduled) return;
    this.saveScheduled = true;
    setImmediate(() => {
      this.saveScheduled = false;
      this.flush().catch((err) => log.error('state save failed', { error: err.message }));
    });
  }

  // Writes are serialized so two saves never race on the temp file.
  flush() {
    this.saving = (this.saving || Promise.resolve()).then(() => this.write());
    return this.saving;
  }

  async write() {
    if (!this.dirty || !this.file) return;
    this.dirty = false;
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ seq: this.seq, ...this.state }), { mode: 0o600 });
    await rename(tmp, this.file);
  }
}

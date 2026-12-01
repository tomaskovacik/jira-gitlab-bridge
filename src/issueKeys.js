// SPDX-License-Identifier: GPL-3.0-or-later
// Extracts Jira issue keys (e.g. ABC-123) from free text.

const ISSUE_KEY_RE = /(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]+-[1-9][0-9]*)(?![A-Za-z0-9_])/g;

export function extractIssueKeys(texts, allowedProjectKeys = []) {
  const allowed = new Set(allowedProjectKeys);
  const keys = new Set();
  for (const text of texts) {
    if (!text) continue;
    for (const match of String(text).toUpperCase().matchAll(ISSUE_KEY_RE)) {
      const key = match[1];
      if (allowed.size && !allowed.has(key.slice(0, key.lastIndexOf('-')))) continue;
      keys.add(key);
    }
  }
  return [...keys];
}

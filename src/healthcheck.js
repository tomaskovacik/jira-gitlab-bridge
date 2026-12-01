// SPDX-License-Identifier: GPL-3.0-or-later
// Container health probe; the distroless runtime image has no shell, curl or wget.

const port = process.env.PORT || 8080;
const scheme = process.env.TLS_CERT_FILE ? 'https' : 'http';
if (scheme === 'https') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // loopback probe against our own cert

fetch(`${scheme}://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2000) }).then(
  (res) => process.exit(res.ok ? 0 : 1),
  () => process.exit(1),
);

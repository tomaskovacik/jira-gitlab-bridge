// SPDX-License-Identifier: GPL-3.0-or-later
// Container health probe; the distroless runtime image has no shell, curl or wget.
// With TLS enabled the probe only checks that the port accepts connections, so it never
// has to disable certificate validation to talk to 127.0.0.1.

import { connect } from 'node:net';

const port = Number(process.env.PORT || 8080);

if (process.env.TLS_CERT_FILE) {
  const socket = connect({ host: '127.0.0.1', port, timeout: 2000 });
  socket.on('connect', () => {
    socket.destroy();
    process.exit(0);
  });
  socket.on('timeout', () => process.exit(1));
  socket.on('error', () => process.exit(1));
} else {
  fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2000) }).then(
    (res) => process.exit(res.ok ? 0 : 1),
    () => process.exit(1),
  );
}

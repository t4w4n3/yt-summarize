#!/bin/sh
# Wait until the host has a default route AND DNS resolves, so that pasta
# (rootless podman networking, spawned by podman-restart at boot) copies a
# complete host network config instead of a degraded one. Fail-open: on
# timeout, warn and exit 0 so container autostart is never blocked forever.
set -u

timeout_secs=${WAIT_HOST_NETWORK_TIMEOUT_SECS:-120}
poll_secs=${WAIT_HOST_NETWORK_POLL_SECS:-2}
probe_host=${WAIT_HOST_NETWORK_PROBE_HOST:-openrouter.ai}
deadline=$(($(date +%s) + timeout_secs))

while :; do
  if ip route show default 2>/dev/null | grep -q '^default ' \
    && timeout 5 getent ahosts "${probe_host}" >/dev/null 2>&1; then
    exit 0
  fi
  now=$(date +%s)
  if [ "${now}" -ge "${deadline}" ]; then
    echo "wait-host-network: timed out after ${timeout_secs}s waiting for default route + DNS (${probe_host}); proceeding anyway" >&2
    exit 0
  fi
  sleep "${poll_secs}"
done

#!/bin/sh
set -eu

set -- -n --listening-port=3478 --fingerprint --use-auth-secret \
    "--realm=$TURN_DOMAIN" "--static-auth-secret=$TURN_SECRET" \
    --min-port=49160 --max-port=49200 --no-cli --no-multicast-peers \
    --no-tls --no-dtls --log-file=stdout

if [ -n "${TURN_EXTERNAL_IP:-}" ]; then
    set -- "$@" "--external-ip=$TURN_EXTERNAL_IP"
fi

exec turnserver "$@"

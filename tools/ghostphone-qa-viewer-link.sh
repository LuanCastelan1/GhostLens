#!/bin/bash
# Forward only the QA viewer's loopback signaling endpoint. No Android traffic.
set -eu
delay=2
while true; do
  started=$SECONDS
  ssh -NT -o BatchMode=yes -o ExitOnForwardFailure=yes -o ConnectTimeout=8 \
    -o ServerAliveInterval=5 -o ServerAliveCountMax=2 \
    -L 127.0.0.1:48185:127.0.0.1:48176 "${1:?QA SSH host required}" || code=$?
  if [[ ${code:-0} != 255 ]]; then exit "${code:-0}"; fi
  if (( SECONDS-started>30 )); then delay=2; fi
  sleep "$delay"
  if (( delay<16 )); then delay=$((delay*2)); fi
  code=0
done

#!/usr/bin/env bash
# Temporary QA network guard. Only the isolated QA network namespace is changed.
set -euo pipefail
uuid=4c04e0ee-d773-48b3-b684-7f0eefcaf8ba
n=ghostphone-cloud-${uuid//-/}
id=$(docker inspect -f '{{.Id}}' "$n")
[[ $(docker inspect -f '{{index .Config.Labels "ghostlens.cloud.persona"}}' "$id") == "$uuid" ]]
[[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$id") == bridge ]]
pid=$(docker inspect -f '{{.State.Pid}}' "$id")
[[ "$pid" -gt 1 ]]
exec 9<"/proc/$pid/ns/net"
[[ ! /proc/self/fd/9 -ef /proc/1/ns/net ]]
[[ $(docker inspect -f '{{.State.Pid}}' "$id") == "$pid" ]]
net(){ nsenter --net=/proc/self/fd/9 -- "$@"; }
android(){ docker exec "$id" /system/bin/sh -c "$1"; }
case "${1:-}" in
lock)
  net nft -f - <<'RULES'
create table inet ghostqa
add chain inet ghostqa outbound { type filter hook output priority -10; policy drop; }
add rule inet ghostqa outbound oifname "lo" accept
add rule inet ghostqa outbound oifname "eth0" ip daddr 172.17.0.1 tcp sport 5555 tcp flags & ack == ack accept
add rule inet ghostqa outbound counter drop
RULES
;;
selftest)
  # Only a private two-endpoint test link, no forwarding or public gateway.
  ! net ip link show gtqa0 >/dev/null 2>&1 || exit 1
  peer=glqa$$
  locked=0
  linked=0
  cleanup(){
    if ((linked)); then net ip link del gtqa0 || true; fi
    ip netns del "$peer" || true
    if ((locked)); then net nft delete table inet ghostqa; fi
  }
  ip netns add "$peer"
  trap cleanup EXIT
  trap 'exit 130' INT TERM HUP
  net ip link add gtqa0 type veth peer name gtpeer netns "$peer"
  linked=1
  ip -n "$peer" addr add 192.0.2.2/30 dev gtpeer
  ip -n "$peer" link set gtpeer up
  net ip addr add 192.0.2.1/30 dev gtqa0
  net ip link set gtqa0 up
  check_adb(){
    local addr
    addr=$(docker port "$id" 5555/tcp)
    [[ "$addr" =~ ^127[.]0[.]0[.]1:[0-9]+$ && "$addr" != 127.0.0.1:5555 ]]
    timeout 5 adb -s "$addr" shell wm size </dev/null | grep 720x1280
  }
  check_adb
  net ping -I gtqa0 -c2 -W1 192.0.2.2
  bash "$0" lock
  locked=1
  net nft insert rule inet ghostqa outbound oifname gtqa0 ip daddr 192.0.2.2 icmp type echo-request accept
  net ping -I gtqa0 -c2 -W1 192.0.2.2
  echo "private path OK"
  net ip link del gtqa0
  linked=0
  net ip route get 1.1.1.1 |grep 'dev eth0'
  if android 'nc -w 2 1.1.1.1 443 </dev/null'; then echo "unexpected fallback"; exit 1; fi
  if android 'ping -c1 -W1 1.1.1.1 >/dev/null'; then exit 1; fi
  check_adb
  net nft list table inet ghostqa | grep -E 'counter packets [1-9][0-9]* bytes'
  echo "fallback blocked, ADB OK"
  ;;
status) net nft list table inet ghostqa ;;
unlock) net nft delete table inet ghostqa ;;
*) echo 'usage: lock | status | unlock | selftest' >&2; exit 2 ;;
esac

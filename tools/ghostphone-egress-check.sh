#!/usr/bin/env bash
# Diagnostic and emergency containment for the current Android network namespace.
set -eu
n=ghostphone-cloud-b56c181cb25f4396b2e21358186e06b1
pid=$(docker inspect "$n" -f '{{.State.Pid}}')
test "$pid" -gt 1
test "$(docker inspect "$n" -f '{{index .Config.Labels "ghostlens.cloud.persona"}}')" = b56c181c-b25f-4396-b2e2-1358186e06b1
exec 9<"/proc/$pid/ns/net"
test "$(readlink /proc/self/fd/9)" != "$(readlink /proc/self/ns/net)"
net(){ nsenter --net=/proc/self/fd/9 "$@"; }
probe(){
  local trace
  trace=$(net curl --noproxy '*' -4fsS --max-time 5 https://1.1.1.1/cdn-cgi/trace) || return 1
  printf '%s\n' "$trace" | grep -E '^(ip|loc)='
}
case "${1:-status}" in
status)
 if net nft list table inet ghost_privacy >/dev/null 2>&1;then echo "Bloqueio local ativo";fi
 probe || echo "Sem saída IPv4 confirmada"
 ;;
protect)
 if ! net nft list table inet ghost_privacy >/dev/null 2>&1;then
 net nft -f - <<'RULES'
table inet ghost_privacy {
 chain outgoing {
  type filter hook output priority -50; policy drop;
  oifname "lo" accept
  ip daddr 172.17.0.1 tcp sport 5555 tcp flags & ack == ack accept
  counter drop
 }
}
RULES
 fi
 if probe; then echo "Falha de isolamento"; exit 2; fi
 net nft list chain inet ghost_privacy outgoing
 docker exec "$n" /system/bin/getprop sys.boot_completed
 ;;
*) exit 1;;
esac

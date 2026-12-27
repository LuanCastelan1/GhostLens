#!/bin/bash
# Private laboratory ONLY. Invoked through operator SSH, never by a public API.
# Keep the signaling URL as the only stdout line, even during first boot.
exec 3>&1
exec 1>&2
set -euo pipefail
trap 'echo "lab start failed at line $LINENO" >&2' ERR
umask 077
id=4c04e0ee-d773-48b3-b684-7f0eefcaf8ba
n=ghostphone-cloud-${id//-/}
cd /tmp/rtcqa.ZWZXDW/soak
exec 8>button.lock
flock -w 100 8
[[ $(docker inspect -f '{{index .Config.Labels "ghostlens.cloud.persona"}}' "$n") == "$id" ]]
[[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$n") == bridge ]]
[[ -x ../v/bin/python && -s scrcpy-server && -s ../guard-test.sh ]]
worker=/opt/ghostlens/managed-cloud/ghostphone-cloud-worker.py
state=$(python3 "$worker" start "$id")
[[ "$state" == running ]] || { echo "capacity" >&2; exit 1; }
if ! bash ../guard-test.sh status 2>/dev/null | grep -q "policy drop"; then
  bash ../guard-test.sh lock || { python3 "$worker" stop "$id"; exit 1; }
fi
bash ../guard-test.sh status | grep -q 'policy drop' 
for i in {1..80}; do
  if [[ $(docker exec "$n" /system/bin/getprop sys.boot_completed 2>/dev/null) == 1 ]]; then break; fi
  sleep 1
done
[[ $(docker exec "$n" /system/bin/getprop sys.boot_completed) == 1 ]]
ready(){
  [[ -s button.log ]] || return 1
  url=$(head -1 button.log)
  [[ "$url" =~ ^http://127\.0\.0\.1:48178/[A-Za-z0-9_-]{32}$ ]] || return 1
  curl -fs --max-time 3 "$url" >/dev/null
}
if ! ready; then
  sed s/48177/48178/g ghostphone-rtc-qa.py >button.py
  nohup timeout 10800 ../v/bin/python -u button.py >button.log 2>&1 </dev/null 8>&- 3>&- &
  for i in {1..15}; do sleep 1; if ready; then break; fi; done
fi
ready
echo "$url" >&3

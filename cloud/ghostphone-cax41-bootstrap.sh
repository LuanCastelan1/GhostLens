#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
source /etc/ghostphone-node.env
home=/opt/ghostphone-node
host=${GHOSTPHONE_VIEWER_ORIGIN#https://}

test "$(dpkg --print-architecture)" = arm64
apt-get update
apt-get install -y docker.io adb ffmpeg nginx curl snapd
snap install --classic certbot
certbot=/snap/bin/certbot
cert_target=(-d "$host")
if [ "$GHOSTPHONE_VIEWER_TRANSPORT" = ip ]; then
  host=$(curl --noproxy '*' -fsS --retry 5 --max-time 5 http://169.254.169.254/hetzner/v1/metadata/public-ipv4)
  python3 -c 'import ipaddress,sys; assert ipaddress.IPv4Address(sys.argv[1]).is_global' "$host"
  GHOSTPHONE_VIEWER_ORIGIN="https://$host"
  sed -i "s|^GHOSTPHONE_VIEWER_ORIGIN=.*|GHOSTPHONE_VIEWER_ORIGIN=$GHOSTPHONE_VIEWER_ORIGIN|" /etc/ghostphone-node.env
  chmod 0600 /etc/ghostphone-node.env
  cert_target=(--preferred-profile shortlived --ip-address "$host")
fi
systemctl enable --now docker
modprobe binder_linux devices=binder,hwbinder,vndbinder || {
  apt-get install -y "linux-modules-extra-$(uname -r)"
  modprobe binder_linux devices=binder,hwbinder,vndbinder
}
printf '%s\n' binder_linux > /etc/modules-load.d/ghostphone-binder.conf
printf '%s\n' 'options binder_linux devices=binder,hwbinder,vndbinder' > /etc/modprobe.d/ghostphone-binder.conf
docker pull hrtrex/redroid:12.0.0_arm64-latest
smoke=0695f9c8-07bd-4cb9-a202-22d583f65e66
smoke_name=ghostphone-cloud-0695f9c807bd4cb9a20222d583f65e66
cleanup() {
  docker rm -f "$smoke_name" >/dev/null 2>&1 || true
  docker volume rm "$smoke_name-data" >/dev/null 2>&1 || true
}
trap cleanup EXIT
python3 "$home/ghostphone-cloud-worker.py" provision "$smoke"
docker start "$smoke_name"
timeout 180 bash -c 'until [ "$(docker exec "$1" /system/bin/getprop sys.boot_completed 2>/dev/null | tr -d "\r")" = 1 ]; do sleep 3; done' _ "$smoke_name"
cleanup
trap - EXIT

install -d /var/www/ghostphone-acme
rm -f /etc/nginx/sites-enabled/default
cat > /etc/nginx/sites-enabled/ghostphone <<EOF
server {
  listen 80;
  server_name $host;
  location ^~ /.well-known/acme-challenge/ { root /var/www/ghostphone-acme; }
  location / { return 308 https://$host\$request_uri; }
}
EOF
nginx -t
systemctl enable --now nginx
systemctl reload nginx
attempt=0
until "$certbot" certonly --webroot -w /var/www/ghostphone-acme --non-interactive --agree-tos --register-unsafely-without-email "${cert_target[@]}"; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 8 ] || exit 1
  sleep 60
done
cat >> /etc/nginx/sites-enabled/ghostphone <<EOF
server {
  listen 443 ssl;
  server_name $host;
  ssl_certificate /etc/letsencrypt/live/$host/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/$host/privkey.pem;
  client_max_body_size 4k;
    location = /gallery {
        client_max_body_size 4500000;
        proxy_pass http://127.0.0.1:9097;
        proxy_read_timeout 30s;
    }
  access_log off;
  location / {
    proxy_pass http://127.0.0.1:9097;
    proxy_buffering off;
    proxy_read_timeout 200s;
    proxy_http_version 1.1;
  }
}
EOF
nginx -t
systemctl reload nginx
install -d /etc/letsencrypt/renewal-hooks/deploy
printf '%s\n' '#!/bin/sh' 'systemctl reload nginx' > /etc/letsencrypt/renewal-hooks/deploy/reload-nginx
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx
systemctl enable --now snap.certbot.renew.timer

for service in gateway worker; do
  program=ghostphone-hd-gateway.py
  args=
  [ "$service" != worker ] || { program=ghostphone-cloud-worker.py; args=worker; }
  cat > "/etc/systemd/system/ghostphone-$service.service" <<EOF
[Unit]
Description=GhostPhone $service
Wants=network-online.target
After=network-online.target docker.service nginx.service
Requires=docker.service
[Service]
EnvironmentFile=/etc/ghostphone-node.env
WorkingDirectory=$home
ExecStart=/usr/bin/python3 $home/$program $args
Restart=on-failure
RestartSec=5
UMask=0077
[Install]
WantedBy=multi-user.target
EOF
done
systemctl daemon-reload
systemctl enable --now ghostphone-gateway
timeout 35 bash -c 'until [ "$(curl -fsS -o /dev/null -w "%{http_code}" "$1/" 2>/dev/null)" = 200 ] && [ "$(curl -sS -o /dev/null -w "%{http_code}" "$1/video" 2>/dev/null)" = 401 ]; do sleep 2; done' _ "$GHOSTPHONE_VIEWER_ORIGIN"
systemctl enable --now ghostphone-worker

#!/bin/bash
# Fully independent install. Touches NOTHING of the SEO dashboard: own user, own dirs, own service, own nginx site file on port 8443.
# Usage: sudo bash install-standalone.sh /path/to/repo [/path/to/db.json]
set -euo pipefail
SRC=${1:?repo path}; DB=${2:-}
CERT=/etc/letsencrypt/live/13-206-242-123.sslip.io
[ -f $CERT/fullchain.pem ] || { echo "cert not found"; exit 1; }
id mre >/dev/null 2>&1 || useradd -r -m -d /var/lib/mre -s /usr/sbin/nologin mre
install -d -o mre -g mre /opt/mre-app /var/lib/mre/data
rm -rf /opt/mre-app/public; cp -r $SRC/server.js $SRC/import.js $SRC/terminal.js $SRC/otp.js $SRC/mail.js $SRC/public /opt/mre-app/; chown -R mre:mre /opt/mre-app
[ -n "$DB" ] && install -o mre -g mre -m 600 "$DB" /var/lib/mre/data/db.json
cat > /etc/systemd/system/mre.service <<'U'
[Unit]
Description=Market Research Engine (standalone)
After=network-online.target
[Service]
User=mre
WorkingDirectory=/opt/mre-app
Environment=PORT=5177
Environment=HOST=127.0.0.1
Environment=DATA_DIR=/var/lib/mre/data
# the Outlook mailbox for sign-in codes; set it with: sudo mre-mail-password
EnvironmentFile=-/etc/mre/mail.env
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=/var/lib/mre
[Install]
WantedBy=multi-user.target
U
install -m 755 $SRC/deploy/mre-mail-password /usr/local/sbin/mre-mail-password
systemctl daemon-reload && systemctl enable --now mre && systemctl restart mre
if [ ! -f /etc/nginx/mre.htpasswd ]; then
  PW=$(openssl rand -base64 12 | tr -d '/+=' | head -c 14)
  echo "admin:$(openssl passwd -apr1 "$PW")" > /etc/nginx/mre.htpasswd
  chmod 640 /etc/nginx/mre.htpasswd; chgrp www-data /etc/nginx/mre.htpasswd
  printf 'user: admin\npassword: %s\nurl: https://13-206-242-123.sslip.io:8443/\n' "$PW" > /root/mre-login.txt; chmod 600 /root/mre-login.txt
fi
cat > /etc/nginx/sites-available/mre <<N
server {
  listen 8443 ssl;
  server_name _;
  ssl_certificate $CERT/fullchain.pem;
  ssl_certificate_key $CERT/privkey.pem;
  server_tokens off;
  add_header X-Robots-Tag "noindex, nofollow" always;
  client_max_body_size 60m;
  location / { proxy_pass http://127.0.0.1:5177; proxy_set_header Host \$host; proxy_read_timeout 120s; }
}
N
ln -sf /etc/nginx/sites-available/mre /etc/nginx/sites-enabled/mre
if nginx -t; then systemctl reload nginx; else rm -f /etc/nginx/sites-enabled/mre; nginx -t && systemctl reload nginx; echo "nginx test failed; removed my site"; exit 1; fi
sleep 1; curl -s localhost:5177/api/import | head -c 60; echo; echo "Done. Login saved in /root/mre-login.txt (sudo cat it)."

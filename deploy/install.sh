#!/bin/bash
# Installs the Market Research Engine next to the SEO dashboard on the same Lightsail server. Run as root: sudo bash install.sh
# Expects the app files in /tmp/mre. Leaves the SEO app alone: adds one nginx include (with a backup) and one systemd service.
set -euo pipefail
SRC=${1:-/tmp/mre}
[ -f "$SRC/server.js" ] || { echo "No app files in $SRC"; exit 1; }
id tritorc >/dev/null 2>&1 || useradd -r -m -d /opt/tritorc-home -s /usr/sbin/nologin tritorc
install -d -o tritorc -g tritorc /opt/tritorc-mre /var/lib/tritorc-mre
rm -rf /opt/tritorc-mre/public
cp -r "$SRC"/server.js "$SRC"/import.js "$SRC"/terminal.js "$SRC"/otp.js "$SRC"/mail.js "$SRC"/public /opt/tritorc-mre/
chown -R tritorc:tritorc /opt/tritorc-mre /var/lib/tritorc-mre; chmod 700 /var/lib/tritorc-mre
cp "$SRC/deploy/tritorc-mre.service" /etc/systemd/system/tritorc-mre.service
systemctl daemon-reload && systemctl enable tritorc-mre && systemctl restart tritorc-mre
install -d /etc/nginx/snippets
grep -v '^#' "$SRC/deploy/nginx-research.conf" > /etc/nginx/snippets/research.conf
CONF=/etc/nginx/sites-available/tritorc
if ! grep -q "snippets/research.conf" "$CONF"; then
  cp "$CONF" "$CONF.bak-$(date +%s)"
  sed -i '0,/^\s*location \/api\/ {/s//    include snippets\/research.conf;\n&/' "$CONF"
  grep -q "snippets/research.conf" "$CONF" || { echo "Could not place the nginx include. Nothing changed in nginx."; exit 1; }
fi
if nginx -t; then systemctl reload nginx; else echo "nginx test failed, restoring"; cp "$(ls -t $CONF.bak-* | head -1)" "$CONF"; nginx -t && systemctl reload nginx; exit 1; fi
sleep 1; curl -s localhost:5177/api/import | head -c 80; echo
echo "Done. Open https://seodashboard.tritorc.com/research/ (same login as the SEO dashboard)."

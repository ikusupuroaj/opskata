#!/usr/bin/env bash
# 標準解答：自動測試用。以 root 執行；可變數字由後端加在最前面：P_site P_days P_org P_legacy
set -euo pipefail
CN="$P_site.example.com"
openssl req -x509 -newkey rsa:2048 -nodes -keyout "/etc/ssl/private/$P_site.key" -out "/etc/ssl/certs/$P_site.crt" -days "$P_days" -subj "/CN=$CN" 2>/dev/null
openssl req -new -key "/etc/ssl/private/$P_site.key" -out "/etc/ssl/$P_site.csr" -subj "/O=$P_org/CN=$CN"
cat > "/etc/nginx/sites-available/$P_site-ssl" <<CONF
server {
    listen 443 ssl;
    server_name $CN;
    ssl_certificate /etc/ssl/certs/$P_site.crt;
    ssl_certificate_key /etc/ssl/private/$P_site.key;
    root /var/www/html;
    index index.html index.nginx-debian.html;
}
CONF
ln -sf "/etc/nginx/sites-available/$P_site-ssl" /etc/nginx/sites-enabled/
nginx -t
systemctl enable nginx
systemctl reload nginx
date -u -d "$(openssl x509 -in /etc/ssl/certs/legacy-api.crt -noout -enddate | cut -d= -f2)" +%F > /opt/answers/legacy-expiry.txt

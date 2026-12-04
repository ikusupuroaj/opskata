#!/usr/bin/env bash
# 標準解答：自動測試用。以 root 執行；可變數字由後端加在最前面：P_site P_p1 P_p2
set -euo pipefail
cat > "/etc/nginx/conf.d/$P_site.conf" <<CONF
upstream ${P_site}_pool {
    server 127.0.0.1:$P_p1;
    server 127.0.0.1:$P_p2;
}
server {
    listen 80 default_server;
    location / {
        proxy_pass http://${P_site}_pool;
    }
}
CONF
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable nginx
systemctl reload nginx

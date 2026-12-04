#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_site P_port P_wrong
set -euo pipefail
sed -i "/[[:space:]]$P_site\.lab\.internal\$/d" /etc/hosts
echo "127.0.0.1 $P_site.lab.internal" >> /etc/hosts
sed -i "s/^PORT=$P_wrong\$/PORT=$P_port/" "/etc/default/$P_site-web"
systemctl restart "$P_site-web"
while iptables -C INPUT -p tcp --dport "$P_port" -j DROP 2>/dev/null; do iptables -D INPUT -p tcp --dport "$P_port" -j DROP; done
for _ in $(seq 20); do curl -s -m 2 "http://127.0.0.1:$P_port/" >/dev/null && break; sleep 0.5; done

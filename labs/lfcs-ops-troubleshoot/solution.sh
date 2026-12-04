#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_svc P_port P_hog
set -euo pipefail
chmod +x "/usr/local/bin/$P_svc"
systemctl enable --now "$P_svc"
for _ in $(seq 20); do curl -s -m 2 "http://127.0.0.1:$P_port/" >/dev/null && break; sleep 0.5; done
echo "$P_hog" > /opt/answers/cpuhog.txt
pkill -x "$P_hog"
for _ in $(seq 10); do pgrep -x "$P_hog" >/dev/null || break; sleep 0.5; done

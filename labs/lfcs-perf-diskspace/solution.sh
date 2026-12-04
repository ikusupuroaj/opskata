#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_app P_old
set -euo pipefail
M=/srv/$P_app
# 等預埋完成（第一次啟動的 worker 刪掉自己的日誌）
for _ in $(seq 1 30); do [[ -e /var/lib/lab-seed/delete-worker-log ]] || break; sleep 1; done
mkdir -p /opt/answers
find "$M" -type f -printf '%s %p\n' | sort -n | tail -1 | cut -d' ' -f2- > /opt/answers/biggest.txt
systemctl restart "$P_app-worker"
rm -f "$M/logs/$P_old"
sync

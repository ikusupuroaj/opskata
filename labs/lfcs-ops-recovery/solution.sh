#!/usr/bin/env bash
# 標準解答：自動測試用（scripts/selftest-lab.js 會先驗收一次確認全錯，執行本檔後再驗收確認全對）。
# 以 root 執行；可變數字由後端加在最前面：P_data P_file P_logs
set -euo pipefail
rc=0; e2fsck -fy -b 32768 -B 4096 /dev/loop10 || rc=$?
(( rc <= 2 )) || { echo "e2fsck 結束碼 $rc" >&2; exit 1; }
awk -v m="$P_logs" '$1 !~ /^#/ && $2 == m { $3 = "ext4" } { print }' /etc/fstab > /etc/fstab.new
cat /etc/fstab.new > /etc/fstab && rm /etc/fstab.new
systemctl daemon-reload
mount -a
mount -o remount,rw "$P_logs"
findmnt "$P_data" >/dev/null
